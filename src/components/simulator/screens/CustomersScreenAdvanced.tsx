/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  FilePlus2,
  Merge,
  Printer,
  Search,
  Share2,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { db } from '../../../db/sqlite-simulation.ts';
import type {
  Customer,
  CustomerPayment,
  Sale,
  SaleItem,
  ShareOutboxItem,
} from '../../../types/index.ts';
import { formatCurrency } from '../../../utils/pureLogic.ts';
import {
  buildCustomerTimeline,
  computeCustomerDashboardCards,
  type CustomerFilter,
  type CustomerSort,
  type CustomerTimelineRow,
  filterAndSortCustomers,
  formatCreditInvoiceShareText,
  formatDateTimeDisplay,
  formatPaymentReceiptShareText,
  formatPaymentReminderShareText,
  formatStatementShareText,
} from '../../../utils/customerLogic.ts';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { ShareDispatchModal } from '../ShareDispatchModal.tsx';
import { CustomerFormModal } from '../customers/CustomerFormModal.tsx';
import { CreditInvoiceModal } from '../customers/CreditInvoiceModal.tsx';
import { PaymentReceiptModal } from '../customers/PaymentReceiptModal.tsx';
import { CustomerCard } from '../customers/CustomerCard.tsx';
import { ShareMenuModal } from '../customers/ShareMenuModal.tsx';
import { OutboxQueueModal } from '../customers/OutboxQueueModal.tsx';
import { AnimatedNumber } from '../../motion/MotionPrimitives.tsx';
import {
  buildCustomersSummaryReportDocument,
  printUnifiedDocument,
} from '../../../services/printDocumentService.ts';
import { translateBluetoothError } from '../../../services/bluetoothPrinter.ts';

interface Props {
  storeId: number;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
  onBack?: () => void;
}

export const CustomersScreenAdvanced: React.FC<Props> = ({
  storeId,
  onNavigate,
  onBack,
}) => {
  const { isDarkMode, theme } = useTheme();
  const isRestricted = db.getStoreRestriction(storeId).restricted;
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [allPayments, setAllPayments] = useState<CustomerPayment[]>([]);
  const [outbox, setOutbox] = useState<ShareOutboxItem[]>([]);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CustomerFilter>('all');
  const [sort, setSort] = useState<CustomerSort>('recent_activity');
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [toast, setToast] = useState('');

  // Modal controls
  const [customerFormState, setCustomerFormState] = useState<{
    open: boolean;
    mode: 'add' | 'edit';
    customer?: Customer | null;
    focusField?: 'phone' | 'due' | 'name';
  }>({ open: false, mode: 'add' });

  const [creditInvoiceState, setCreditInvoiceState] = useState<{
    open: boolean;
    fixedCustomer: Customer | null;
  }>({ open: false, fixedCustomer: null });

  const [paymentCustomer, setPaymentCustomer] = useState<Customer | null>(null);
  const [shareMenuCustomer, setShareMenuCustomer] = useState<Customer | null>(null);

  const [shareDispatch, setShareDispatch] = useState<{
    open: boolean;
    customerId?: number | null;
    customerName?: string;
    targetPhone?: string;
    title: string;
    messageText: string;
    reference?: string;
  } | null>(null);

  const [itemsDetailState, setItemsDetailState] = useState<{
    customer: Customer;
    row: CustomerTimelineRow;
  } | null>(null);

  const [scheduleState, setScheduleState] = useState<{
    customer: Customer;
    dueDate: string;
  } | null>(null);

  const [mergeState, setMergeState] = useState<{
    primary: Customer;
    targetId: string;
    search?: string;
  } | null>(null);

  const [archiveConfirmCustomer, setArchiveConfirmCustomer] = useState<Customer | null>(null);
  const [deleteConfirmCustomer, setDeleteConfirmCustomer] = useState<Customer | null>(null);
  const [isOutboxOpen, setIsOutboxOpen] = useState(false);
  const [recentUpdatedCustomerId, setRecentUpdatedCustomerId] = useState<number | null>(null);

  const flashUpdatedCustomer = useCallback((customerId: number) => {
    setRecentUpdatedCustomerId(customerId);
    window.setTimeout(() => {
      setRecentUpdatedCustomerId((cur) => (cur === customerId ? null : cur));
    }, 1000);
  }, []);

  const notify = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 3800);
  }, []);

  const load = useCallback(() => {
    setCustomers(db.getCustomers(storeId));
    setAllPayments(db.getCustomerPayments(storeId));
    setOutbox(db.getShareOutbox(storeId));
  }, [storeId]);

  useEffect(() => {
    load();
  }, [load]);

  const storeName = db.findUserById(storeId)?.store_name || 'بقالتي برو';
  const products = useMemo(() => db.getProducts(storeId), [storeId, customers]);

  const { salesByCustomer, paymentsByCustomer, saleItemsBySaleId, timelinesByCustomer } = useMemo(() => {
    const sMap = new Map<number, Sale[]>();
    const pMap = new Map<number, CustomerPayment[]>();
    const iMap = new Map<number, SaleItem[]>();
    const tMap = new Map<number, CustomerTimelineRow[]>();
    const allReturns = db.getReturns(storeId);

    for (const c of customers) {
      const custSales = db.getCustomerSales(storeId, c.id);
      const custPayments = db.getCustomerPayments(storeId, c.id);
      const custReturns = allReturns.filter((r) => r.customer_id === c.id);
      const custLedger = db.getCustomerLedger(storeId, c.id);
      for (const s of custSales) {
        iMap.set(s.id, db.getSaleItems(s.id));
      }
      sMap.set(c.id, custSales);
      pMap.set(c.id, custPayments);
      tMap.set(c.id, buildCustomerTimeline(c, custSales, custPayments, iMap, custReturns, custLedger));
    }

    return {
      salesByCustomer: sMap,
      paymentsByCustomer: pMap,
      saleItemsBySaleId: iMap,
      timelinesByCustomer: tMap,
    };
  }, [customers, storeId]);

  const cardStats = useMemo(
    () => computeCustomerDashboardCards(customers, allPayments),
    [customers, allPayments],
  );

  const filtered = useMemo(
    () =>
      filterAndSortCustomers(customers, {
        query,
        filter,
        sort,
        salesByCustomer,
        paymentsByCustomer,
      }),
    [customers, query, filter, sort, salesByCustomer, paymentsByCustomer],
  );

  const pendingOutboxCount = outbox.filter((i) => i.status !== 'sent').length;

  const openShareDispatchForText = (params: {
    customer: Customer;
    title: string;
    messageText: string;
    reference?: string;
  }) => {
    setShareDispatch({
      open: true,
      customerId: params.customer.id,
      customerName: params.customer.name,
      targetPhone: params.customer.phone,
      title: params.title,
      messageText: params.messageText,
      reference: params.reference,
    });
  };

  const handleSaveCustomerForm = (payload: {
    name: string;
    phone: string;
    openingBalance: number;
    totalDebt?: number;
    creditLimit: number;
    category: 'جديد' | 'منتظم' | 'VIP' | 'موقوف';
    nextDueAt?: string;
    notes?: string;
  }) => {
    if (isRestricted) return;
    if (customerFormState.mode === 'add') {
      const inserted = db.insertCustomer(storeId, payload.name, payload.phone, payload.openingBalance, {
        credit_limit: payload.creditLimit,
        category: payload.category,
        next_due_at: payload.nextDueAt,
        notes: payload.notes,
      });
      setCustomerFormState({ open: false, mode: 'add' });
      load();
      if (inserted?.id) flashUpdatedCustomer(inserted.id);
      notify('تم حفظ العميل وإضافته إلى القائمة والإحصائيات');
    } else if (customerFormState.customer) {
      const updatedId = customerFormState.customer.id;
      db.updateCustomer(storeId, updatedId, {
        name: payload.name,
        phone: payload.phone,
        opening_balance: payload.openingBalance,
        total_debt: payload.totalDebt,
        credit_limit: payload.creditLimit,
        category: payload.category,
        next_due_at: payload.nextDueAt,
        notes: payload.notes,
      });
      setCustomerFormState({ open: false, mode: 'add' });
      load();
      flashUpdatedCustomer(updatedId);
      notify('تم تحديث بيانات العميل وإعادة احتساب الأرصدة');
    }
  };

  const handleSaveCreditInvoice = async (
    payload: {
      customerId?: number | null;
      customerName?: string;
      items: Array<{ product_id?: number; product_name: string; qty: number; price: number; price_entered: boolean }>;
      totalAmount: number;
      notes?: string;
      idempotencyKey: string;
    },
    shareAfterSave: boolean,
  ) => {
    if (isRestricted) return;
    let result: ReturnType<typeof db.insertManualCreditInvoice>;
    try {
      result = await db.runCriticalWrite(() => db.insertManualCreditInvoice(storeId, payload));
    } catch (error) {
      notify(`لم يتم حفظ الفاتورة الآجلة في قاعدة البيانات: ${error instanceof Error ? error.message : 'خطأ تخزين'}. لم يُسجل أي تغيير.`);
      return;
    }
    setCreditInvoiceState({ open: false, fixedCustomer: null });
    load();
    flashUpdatedCustomer(result.customer.id);
    notify(
      result.customerCreated
        ? `تم فتح حساب للعميل ${result.customer.name} وحفظ الفاتورة الآجلة #${result.sale.id}`
        : `تم حفظ الفاتورة الآجلة #${result.sale.id} وتحديث مديونية ${result.customer.name}`,
    );

    if (shareAfterSave) {
      const text = formatCreditInvoiceShareText({
        storeName,
        customerName: result.customer.name,
        customerTotalDebt: result.customer.total_debt,
        sale: result.sale,
        items: result.items,
      });
      openShareDispatchForText({
        customer: result.customer,
        title: `مشاركة فاتورة آجلة #${result.sale.id}`,
        messageText: text,
        reference: `INV-${result.sale.id}`,
      });
    }
  };

  const handleSavePaymentReceipt = async (
    payload: {
      amount: number;
      method: CustomerPayment['method'];
      notes?: string;
      idempotencyKey: string;
    },
    shareAfterSave: boolean,
  ) => {
    if (isRestricted || !paymentCustomer) return;
    let payment: ReturnType<typeof db.payCustomerDebt>;
    try {
      payment = await db.runCriticalWrite(() =>
        db.payCustomerDebt(storeId, paymentCustomer.id, payload.amount, {
          method: payload.method,
          notes: payload.notes,
          idempotencyKey: payload.idempotencyKey,
        }),
      );
    } catch (error) {
      notify(`لم يتم حفظ سند القبض في قاعدة البيانات: ${error instanceof Error ? error.message : 'خطأ تخزين'}. لم يُخصم أي مبلغ.`);
      return;
    }
    const updatedCustomer = db.getCustomerById(storeId, paymentCustomer.id) || paymentCustomer;
    setPaymentCustomer(null);
    load();
    flashUpdatedCustomer(updatedCustomer.id);
    if ((payment.credit_added_amount || 0) > 0) {
      notify(
        (payment.debt_applied_amount || 0) > 0
          ? `تم تسديد كامل دين العميل، ويوجد رصيد دائن بقيمة ${formatCurrency(payment.credit_added_amount || 0)} لصالح العميل.`
          : `تم تسجيل رصيد دائن بقيمة ${formatCurrency(payment.credit_added_amount || 0)} لصالح العميل.`,
      );
    } else {
      notify(`تم حفظ سند القبض #${payment.id} وتحديث رصيد العميل`);
    }

    if (shareAfterSave) {
      const text = formatPaymentReceiptShareText({
        storeName,
        customerName: updatedCustomer.name,
        payment,
        remainingBalance: updatedCustomer.total_debt,
      });
      openShareDispatchForText({
        customer: updatedCustomer,
        title: `مشاركة سند قبض #${payment.id}`,
        messageText: text,
        reference: payment.receipt_number,
      });
    }
  };

  const shareTimelineRow = (customer: Customer, row: CustomerTimelineRow) => {
    if (row.kind === 'invoice' && row.sale) {
      const text = formatCreditInvoiceShareText({
        storeName,
        customerName: customer.name,
        customerTotalDebt: customer.total_debt,
        sale: row.sale,
        items: row.items || [],
      });
      openShareDispatchForText({
        customer,
        title: `مشاركة فاتورة #${row.sale.id}`,
        messageText: text,
        reference: `INV-${row.sale.id}`,
      });
    } else if (row.kind === 'payment' && row.payment) {
      const text = formatPaymentReceiptShareText({
        storeName,
        customerName: customer.name,
        payment: row.payment,
        remainingBalance: row.balanceAfter,
      });
      openShareDispatchForText({
        customer,
        title: `مشاركة سند قبض #${row.payment.id}`,
        messageText: text,
        reference: row.payment.receipt_number,
      });
    } else {
      const summary = db.getCustomerSummary(storeId, customer.id);
      const salesWithItems = (salesByCustomer.get(customer.id) || []).map((sale) => ({
        sale,
        items: saleItemsBySaleId.get(sale.id) || [],
      }));
      const text = formatStatementShareText({
        storeName,
        customer,
        salesWithItems,
        payments: paymentsByCustomer.get(customer.id) || [],
        totalInvoices: summary.totalInvoices,
        totalPayments: summary.totalPayments,
      });
      openShareDispatchForText({
        customer,
        title: `مشاركة كشف حساب ${customer.name}`,
        messageText: text,
        reference: `STMT-${customer.id}`,
      });
    }
  };

  const shareCustomerStatement = (customer: Customer) => {
    const summary = db.getCustomerSummary(storeId, customer.id);
    const salesWithItems = (salesByCustomer.get(customer.id) || []).map((sale) => ({
      sale,
      items: saleItemsBySaleId.get(sale.id) || [],
    }));
    const text = formatStatementShareText({
      storeName,
      customer,
      salesWithItems,
      payments: paymentsByCustomer.get(customer.id) || [],
      totalInvoices: summary.totalInvoices,
      totalPayments: summary.totalPayments,
    });
    openShareDispatchForText({
      customer,
      title: `كشف حساب / إجمالي المديونية — ${customer.name}`,
      messageText: text,
      reference: `STMT-${customer.id}`,
    });
  };

  const remindCustomer = (customer: Customer) => {
    if ((customer.total_debt || 0) <= 0) {
      notify(`لا توجد مديونية حالية على العميل ${customer.name}`);
      return;
    }
    const text = formatPaymentReminderShareText({
      storeName,
      customer,
      customTemplate: db.getSharedPreferences().custom_payment_reminder_template,
    });
    openShareDispatchForText({
      customer,
      title: `تذكير سداد ودي — ${customer.name}`,
      messageText: text,
      reference: `REMIND-${customer.id}`,
    });
  };

  const handlePrintCustomersReport = async () => {
    try {
      const doc = buildCustomersSummaryReportDocument({
        storeName,
        customers,
      });
      const res = await printUnifiedDocument(doc);
      notify(res.message);
    } catch (error) {
      notify(translateBluetoothError(error));
    }
  };

  const statCards: Array<{
    label: string;
    value: string | number;
    numeric: number;
    isCurrency: boolean;
    accent?: string;
  }> = [
    { label: 'إجمالي العملاء', value: cardStats.totalCustomers, numeric: cardStats.totalCustomers, isCurrency: false },
    { label: 'إجمالي الديون', value: formatCurrency(cardStats.totalDebt), numeric: cardStats.totalDebt, isCurrency: true, accent: 'text-red-500' },
    { label: 'ديون قريبة', value: formatCurrency(cardStats.soonDebt), numeric: cardStats.soonDebt, isCurrency: true, accent: 'text-amber-500' },
    { label: 'ديون متأخرة', value: formatCurrency(cardStats.overdueDebt), numeric: cardStats.overdueDebt, isCurrency: true, accent: 'text-red-500' },
    { label: 'المحصل', value: formatCurrency(cardStats.collected), numeric: cardStats.collected, isCurrency: true, accent: 'text-emerald-500' },
    { label: 'المتعثرون', value: cardStats.troubledCount, numeric: cardStats.troubledCount, isCurrency: false, accent: 'text-purple-500' },
  ];

  const filterButtons: Array<[CustomerFilter, string]> = [
    ['all', 'الكل'],
    ['debtor', 'مدينون'],
    ['clear', 'لهم رصيد صفر'],
    ['overdue', 'متأخرون'],
    ['soon', 'قريبون'],
    ['limit', 'تجاوزوا الحد'],
    ['suspended', 'الموقوفين'],
  ];

  const shareMenuCustomerSales = shareMenuCustomer
    ? [...(salesByCustomer.get(shareMenuCustomer.id) || [])]
        .filter((s) => s.payment_type === 'آجل' || s.remaining_amount > 0)
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
    : [];
  const shareMenuLastSale = shareMenuCustomerSales[0];
  const shareMenuLastPayment = shareMenuCustomer
    ? [...(paymentsByCustomer.get(shareMenuCustomer.id) || [])]
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)[0]
    : undefined;

  const activeFilterLabel = filterButtons.find(([k]) => k === filter)?.[1] || 'الكل';

  return (
    <div className={`relative flex-1 h-full min-h-0 flex flex-col ${theme.screenBg} ${theme.textPrimary} overflow-hidden`}>
      {/* Compact Brand Header */}
      <header className="bp-brand-header text-white px-2.5 py-1.5 space-y-1.5 shadow-sm shrink-0">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => (onBack ? onBack() : onNavigate('dashboard'))}
              aria-label="رجوع إلى الشاشة السابقة"
              className="h-8 w-8 flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 active:scale-95 transition shrink-0"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
            <h2 className="font-extrabold text-[13px] truncate">العملاء والديون</h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handlePrintCustomersReport()}
              aria-label="طباعة تقرير العملاء والديون"
              title="طباعة تقرير العملاء والديون"
              className="h-8 px-2 rounded-lg text-[11px] font-bold flex items-center gap-1 border bg-white/10 text-white border-white/20 hover:bg-white/20 shrink-0 transition active:scale-95"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة</span>
            </button>
            <button
              type="button"
              onClick={() => setIsOutboxOpen(true)}
              aria-label="طابور الإرسال المحلي"
              className={`h-8 px-2.5 rounded-lg text-[11px] font-bold flex items-center gap-1 border shrink-0 transition active:scale-95 ${
                pendingOutboxCount > 0
                  ? 'bg-amber-500 text-[#0B3D2E] border-amber-300'
                  : 'bg-white/10 text-white border-white/20 hover:bg-white/20'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>الطابور</span>
              {pendingOutboxCount > 0 && (
                <span className="px-1 rounded-full bg-[#0B3D2E] text-white text-[9px] font-mono">
                  {pendingOutboxCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Compact Primary Action Buttons */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={isRestricted}
            onClick={() => setCustomerFormState({ open: true, mode: 'add' })}
            className="min-h-[34px] flex items-center justify-center gap-1 bg-[#C9A961] hover:bg-[#d6b76f] active:scale-[0.98] text-[#0B3D2E] px-2.5 py-1 rounded-lg font-extrabold text-[12px] transition shadow-xs disabled:opacity-40 whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5 shrink-0" />
            <span>+ إضافة عميل</span>
          </button>
          <button
            type="button"
            disabled={isRestricted}
            onClick={() => setCreditInvoiceState({ open: true, fixedCustomer: null })}
            className="min-h-[34px] flex items-center justify-center gap-1 bg-white text-[#0B3D2E] hover:bg-emerald-50 active:scale-[0.98] px-2.5 py-1 rounded-lg font-extrabold text-[12px] transition shadow-xs disabled:opacity-40 whitespace-nowrap"
          >
            <FilePlus2 className="w-3.5 h-3.5 shrink-0" />
            <span>+ فاتورة آجلة</span>
          </button>
        </div>
      </header>

      {/* Pending Saved Shares Strip (only shown when saved items exist) */}
      {pendingOutboxCount > 0 && (
        <div
          className={`shrink-0 px-2.5 py-1.5 text-[11px] font-bold flex items-center justify-between gap-2 border-b ${
            isDarkMode
              ? 'bg-amber-950/70 border-amber-800 text-amber-200'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {`يوجد ${pendingOutboxCount} مستند محفوظ في سجل المشاركات جاهز للمشاركة دون إنترنت`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setIsOutboxOpen(true)}
            className="px-2 py-0.5 rounded-lg bg-[#0B3D2E] text-white text-[10px] font-bold shrink-0"
          >
            مشاركة الآن
          </button>
        </div>
      )}

      {/* Lifted Search Bar + Collapsible Categories Toggle */}
      <section aria-label="البحث والفلترة والترتيب" className={`px-2.5 py-1.5 space-y-1.5 border-b shrink-0 ${theme.cardBg} ${theme.borderColor}`}>
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="بحث بالاسم، الهاتف، الفاتورة أو المبلغ..."
              aria-label="بحث بالاسم، الهاتف، رقم الفاتورة أو المبلغ"
              className={`w-full min-h-[38px] ${theme.inputBg} border ${theme.borderColor} rounded-xl px-3 py-1.5 pr-9 text-xs focus:outline-none focus:ring-2 focus:ring-[#C9A961]/40 focus:border-[#C9A961] transition`}
            />
            <Search className={`w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none ${theme.textMuted}`} />
          </div>

          <button
            type="button"
            onClick={() => setFiltersExpanded((prev) => !prev)}
            aria-expanded={filtersExpanded}
            aria-label="إظهار أو إخفاء التصنيفات والترتيب"
            className={`shrink-0 min-h-[38px] inline-flex items-center gap-1 rounded-xl border px-2.5 text-[11px] font-bold transition whitespace-nowrap ${
              filtersExpanded || filter !== 'all'
                ? 'border-[#C9A961] bg-[#0B3D2E] text-[#F5D989]'
                : isDarkMode
                  ? 'border-emerald-900/70 bg-[#121B17] text-gray-200 hover:bg-emerald-950/60'
                  : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-100'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span>{filter === 'all' ? 'التصنيفات' : activeFilterLabel}</span>
            {filtersExpanded ? <ChevronUp className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
          </button>
        </div>

        {/* Collapsible Categories & Sort Panel (collapsed by default) */}
        {filtersExpanded && (
          <div className="space-y-1.5 pt-1 border-t border-gray-500/15">
            <div className="flex flex-wrap gap-1 text-[11px]" role="tablist" aria-label="فلاتر العملاء">
              {filterButtons.map(([key, label]) => {
                const active = filter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(key)}
                    className={`whitespace-nowrap min-h-[32px] px-2.5 py-1 rounded-lg border font-bold transition shrink-0 active:scale-95 ${
                      active
                        ? 'bg-[#0B3D2E] text-[#F5D989] border-[#C9A961]'
                        : isDarkMode
                          ? 'bg-[#121B17] text-gray-200 border-emerald-900/70 hover:bg-emerald-950/60'
                          : 'bg-gray-50 text-gray-800 border-gray-300 hover:bg-gray-100'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as CustomerSort)}
              aria-label="ترتيب العملاء"
              className={`w-full min-h-[36px] ${theme.inputBg} border ${theme.borderColor} rounded-lg px-2.5 py-1 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-[#C9A961]/40 focus:border-[#C9A961]`}
            >
              <option value="debt_desc">أعلى مديونية</option>
              <option value="debt_asc">أقل مديونية</option>
              <option value="recent_activity">الأحدث حركة</option>
              <option value="name">الأبجدي (أ - ي)</option>
              <option value="due_soon">الأقرب موعد سداد</option>
            </select>
          </div>
        )}
      </section>

      {/* Scrollable Area: Live Stat Cards + Customer Cards List */}
      <main className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 space-y-2 pb-20">
        {/* Top 6 Compact Live Stat Cards (scroll smoothly with list) */}
        <section aria-label="إحصائيات العملاء والديون" className="grid grid-cols-3 gap-1.5">
          {statCards.map((card, idx) => (
            <div
              key={card.label}
              className={`bp-stagger-card bp-pressable bp-lux-card ${theme.cardBg} border ${theme.borderColor} rounded-lg px-1.5 py-1 text-center shadow-2xs min-w-0`}
              style={{ '--bp-delay': `${idx * 20}ms` } as React.CSSProperties}
            >
              <p className={`text-[9px] leading-tight font-bold truncate ${theme.textSecondary}`}>{card.label}</p>
              <p className={`font-extrabold text-[11px] leading-tight mt-0.5 font-mono tabular-nums truncate ${card.accent || theme.textPrimary}`}>
                <AnimatedNumber
                  value={card.numeric}
                  formatter={card.isCurrency ? formatCurrency : (v) => String(Math.round(v))}
                />
              </p>
            </div>
          ))}
        </section>

        {filtered.length === 0 ? (
          <div className={`text-center py-10 text-xs ${theme.textSecondary} space-y-2`}>
            <p className="font-bold">لا توجد نتائج مطابقة</p>
            <p>أضف عميلاً جديداً أو أنشئ فاتورة آجلة مباشرة من الأعلى.</p>
          </div>
        ) : (
          filtered.map((customer, index) => (
            <CustomerCard
              key={customer.id}
              customer={customer}
              highlightUpdated={recentUpdatedCustomerId === customer.id}
              animationIndex={index}
              sales={salesByCustomer.get(customer.id) || []}
              payments={paymentsByCustomer.get(customer.id) || []}
              timeline={timelinesByCustomer.get(customer.id) || []}
              onOpenStatement={(c) =>
                onNavigate('statement', {
                  customerId: c.id,
                  customerName: c.name,
                  customerPhone: c.phone,
                  totalDebt: c.total_debt,
                })
              }
              onOpenNewCreditInvoice={(c) => { if (!isRestricted) setCreditInvoiceState({ open: true, fixedCustomer: c }); }}
              onOpenPayment={(c) => { if (!isRestricted) setPaymentCustomer(c); }}
              onOpenShareMenu={(c) => setShareMenuCustomer(c)}
              onRemindCustomer={remindCustomer}
              onOpenQuickPhone={(c) => { if (!isRestricted) setCustomerFormState({ open: true, mode: 'edit', customer: c, focusField: 'phone' }); }
              }
              onEditCustomer={(c) => { if (!isRestricted) setCustomerFormState({ open: true, mode: 'edit', customer: c, focusField: 'name' }); }
              }
              onScheduleDueDate={(c) =>
                setScheduleState({
                  customer: c,
                  dueDate: c.next_due_at ? c.next_due_at.slice(0, 10) : new Date().toISOString().slice(0, 10),
                })
              }
              onMergeCustomer={(c) => setMergeState({ primary: c, targetId: '' })}
              onArchiveCustomer={(c) => setArchiveConfirmCustomer(c)}
              onRestoreCustomer={(c) => {
                if (isRestricted) return;
                db.restoreCustomer(storeId, c.id);
                load();
                notify(`تمت استعادة العميل ${c.name} إلى القائمة النشطة`);
              }}
              onSafeDeleteCustomer={(c) => setDeleteConfirmCustomer(c)}
              onReleaseSuspended={(c) => {
                if (isRestricted) return;
                db.releaseSuspendedCustomer(storeId, c.id);
                load();
                notify(`تم إخراج العميل ${c.name} من الموقوفين وتفعيل البيع الآجل له`);
              }}
              onAllowCreditOverride={(c, allow) => {
                if (isRestricted) return;
                db.setCustomerCreditOverride(storeId, c.id, allow);
                load();
                notify(
                  allow
                    ? `تم السماح بمواصلة البيع الآجل للعميل ${c.name} رغم بلوغ الحد الائتماني`
                    : `تم إيقاف التجاوز الاستثنائي للحد الائتماني للعميل ${c.name}`,
                );
              }}
              onViewInvoiceItems={(c, row) => setItemsDetailState({ customer: c, row })}
              onShareTimelineRow={shareTimelineRow}
            />
          ))
        )}
      </main>

      {/* Modals */}
      <CustomerFormModal
        isOpen={customerFormState.open}
        mode={customerFormState.mode}
        customer={customerFormState.customer}
        focusField={customerFormState.focusField}
        onClose={() => setCustomerFormState({ open: false, mode: 'add' })}
        onSave={handleSaveCustomerForm}
      />

      <CreditInvoiceModal
        isOpen={creditInvoiceState.open}
        storeId={storeId}
        customers={customers}
        products={products}
        fixedCustomer={creditInvoiceState.fixedCustomer}
        onClose={() => setCreditInvoiceState({ open: false, fixedCustomer: null })}
        onSave={handleSaveCreditInvoice}
      />

      <PaymentReceiptModal
        isOpen={Boolean(paymentCustomer)}
        customer={paymentCustomer}
        onClose={() => setPaymentCustomer(null)}
        onSave={handleSavePaymentReceipt}
      />

      <ShareMenuModal
        isOpen={Boolean(shareMenuCustomer)}
        customer={shareMenuCustomer}
        lastCreditSale={shareMenuLastSale}
        lastPayment={shareMenuLastPayment}
        timeline={shareMenuCustomer ? timelinesByCustomer.get(shareMenuCustomer.id) || [] : []}
        onClose={() => setShareMenuCustomer(null)}
        onSelectLastCreditInvoice={() => {
          if (!shareMenuCustomer || !shareMenuLastSale) return;
          const items = saleItemsBySaleId.get(shareMenuLastSale.id) || [];
          openShareDispatchForText({
            customer: shareMenuCustomer,
            title: `مشاركة آخر فاتورة آجلة #${shareMenuLastSale.id}`,
            messageText: formatCreditInvoiceShareText({
              storeName,
              customerName: shareMenuCustomer.name,
              customerTotalDebt: shareMenuCustomer.total_debt,
              sale: shareMenuLastSale,
              items,
            }),
            reference: `INV-${shareMenuLastSale.id}`,
          });
        }}
        onSelectLastReceipt={() => {
          if (!shareMenuCustomer || !shareMenuLastPayment) return;
          openShareDispatchForText({
            customer: shareMenuCustomer,
            title: `مشاركة آخر سند قبض #${shareMenuLastPayment.id}`,
            messageText: formatPaymentReceiptShareText({
              storeName,
              customerName: shareMenuCustomer.name,
              payment: shareMenuLastPayment,
              remainingBalance: shareMenuCustomer.total_debt,
            }),
            reference: shareMenuLastPayment.receipt_number,
          });
        }}
        onSelectSpecificRow={(row) => {
          if (!shareMenuCustomer) return;
          shareTimelineRow(shareMenuCustomer, row);
        }}
        onSelectStatement={() => {
          if (!shareMenuCustomer) return;
          shareCustomerStatement(shareMenuCustomer);
        }}
      />

      {shareDispatch && (
        <ShareDispatchModal
          isOpen={shareDispatch.open}
          onClose={() => {
            setShareDispatch(null);
            load();
          }}
          storeId={storeId}
          customerId={shareDispatch.customerId}
          customerName={shareDispatch.customerName}
          targetPhone={shareDispatch.targetPhone}
          title={shareDispatch.title}
          messageText={shareDispatch.messageText}
          reference={shareDispatch.reference}
          onOutboxChanged={(msg) => {
            load();
            if (msg) notify(msg);
          }}
        />
      )}

      <OutboxQueueModal
        isOpen={isOutboxOpen}
        items={outbox}
        onClose={() => setIsOutboxOpen(false)}
        onRetryItem={(item) => {
          setIsOutboxOpen(false);
          setShareDispatch({
            open: true,
            customerId: item.customer_id,
            customerName: item.customer_name,
            targetPhone: item.customer_phone,
            title: item.title,
            messageText: item.message_text,
            reference: item.reference,
          });
        }}
        onDeleteItem={(id) => {
          if (isRestricted) return;
          db.removeShareOutboxItem(storeId, id);
          load();
        }}
      />

      {/* Invoice Items Details Modal */}
      {itemsDetailState && (
        <div
          data-modal-overlay="true" className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label="تفاصيل أصناف الفاتورة"
        >
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border ${theme.borderColor} shadow-2xl overflow-hidden`}>
            <div className="bg-[#0B3D2E] text-white p-3.5 flex items-center justify-between border-b border-[#C9A961]/30">
              <h3 className="font-bold text-sm">{itemsDetailState.row.title}</h3>
              <button
                type="button"
                onClick={() => setItemsDetailState(null)}
                aria-label="إغلاق تفاصيل الأصناف"
                className="p-1 hover:bg-white/10 rounded-full text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
              <div className={`text-xs ${theme.textSecondary} flex justify-between`}>
                <span>العميل: <strong className={theme.textPrimary}>{itemsDetailState.customer.name}</strong></span>
                <span className="font-mono">{formatDateTimeDisplay(itemsDetailState.row.date)}</span>
              </div>

              <div className={`rounded-2xl border ${theme.borderColor} divide-y divide-gray-200/20`}>
                {(itemsDetailState.row.items || []).length === 0 ? (
                  <div className={`p-3 text-xs ${theme.textSecondary}`}>
                    فاتورة آجلة مسجلة بإجمالي مباشر دون تفصيل أصناف
                  </div>
                ) : (
                  (itemsDetailState.row.items || []).map((item) => (
                    <div key={item.id} className="p-2.5 flex items-center justify-between text-xs">
                      <div>
                        <p className="font-bold">{item.product_name || `صنف #${item.product_id}`}</p>
                        <p className={`text-[10px] ${theme.textSecondary}`}>
                          الكمية: {item.qty} {item.price > 0 ? `× ${formatCurrency(item.price)}` : '(سعر غير محدد فردياً)'}
                        </p>
                      </div>
                      <span className="font-bold font-mono">
                        {item.price > 0 ? formatCurrency(item.qty * item.price) : '—'}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <div className={`p-3 rounded-2xl border ${theme.borderColor} flex items-center justify-between text-xs`}>
                <span className="font-bold">إجمالي الفاتورة:</span>
                <span className="font-extrabold text-sm font-mono">{formatCurrency(itemsDetailState.row.amount)}</span>
              </div>

              {itemsDetailState.row.note && (
                <div className={`p-2.5 rounded-xl border ${theme.borderColor} text-xs`}>
                  <span className={`font-bold ${theme.textSecondary}`}>الملاحظة: </span>
                  <span>{itemsDetailState.row.note}</span>
                </div>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = itemsDetailState;
                    setItemsDetailState(null);
                    shareTimelineRow(target.customer, target.row);
                  }}
                  className="flex-1 bg-[#1F9D55] hover:bg-[#198748] text-white py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>مشاركة الفاتورة</span>
                </button>
                <button
                  type="button"
                  onClick={() => setItemsDetailState(null)}
                  className={`px-4 py-2.5 rounded-xl border text-xs font-bold ${theme.borderColor}`}
                >
                  إغلاق
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Schedule Due Date Modal */}
      {scheduleState && (
        <div
          data-modal-overlay="true" className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label="جدولة موعد السداد"
        >
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border ${theme.borderColor} p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl`}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm flex items-center gap-1.5">
                <CalendarClock className="w-4 h-4 text-[#C9A961]" />
                <span>جدولة السداد — {scheduleState.customer.name}</span>
              </h3>
              <button type="button" onClick={() => setScheduleState(null)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="date"
              value={scheduleState.dueDate}
              onChange={(e) => setScheduleState({ ...scheduleState, dueDate: e.target.value })}
              className={`w-full ${theme.inputBg} border ${theme.borderColor} rounded-xl px-3 py-2.5 text-xs`}
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isRestricted) return;
                  db.updateCustomer(storeId, scheduleState.customer.id, {
                    next_due_at: scheduleState.dueDate || undefined,
                  });
                  setScheduleState(null);
                  load();
                  notify('تم تحديث موعد السداد المجدول والمؤشرات');
                }}
                className="flex-1 bg-[#0B3D2E] text-white py-2.5 rounded-xl text-xs font-bold border border-[#C9A961]/50"
              >
                حفظ الموعد
              </button>
              <button
                type="button"
                onClick={() => setScheduleState(null)}
                className={`flex-1 min-h-[46px] border py-2.5 rounded-xl text-sm font-bold hover:bg-black/5 dark:hover:bg-white/5 transition ${theme.borderColor}`}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Merge Customer Modal */}
      {mergeState && (
        <div
          data-modal-overlay="true" className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label="دمج عميل"
        >
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border ${theme.borderColor} p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl`}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm flex items-center gap-1.5">
                <Merge className="w-4 h-4 text-[#C9A961]" />
                <span>دمج عميل مع: {mergeState.primary.name}</span>
              </h3>
              <button type="button" onClick={() => setMergeState(null)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className={`text-xs ${theme.textSecondary}`}>
              سيتم نقل جميع فواتير وسندات وأرصدة الحساب المكرر إلى حساب ({mergeState.primary.name}).
            </p>
            <div className="relative">
              <Search className={`w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none ${theme.textMuted}`} />
              <input
                type="search"
                value={mergeState.search || ''}
                onChange={(e) => setMergeState({ ...mergeState, search: e.target.value })}
                placeholder="ابحث باسم العميل أو رقم الهاتف..."
                aria-label="بحث عن العميل المراد دمجه"
                className={`w-full min-h-[44px] ${theme.inputBg} border ${theme.borderColor} rounded-xl px-3 pr-9 text-xs focus:outline-none focus:ring-2 focus:ring-[#C9A961]/40`}
              />
            </div>
            <div className={`max-h-48 overflow-y-auto rounded-xl border ${theme.borderColor} divide-y ${isDarkMode ? 'divide-emerald-900/50' : 'divide-gray-100'}`}>
              {(() => {
                const mq = (mergeState.search || '').trim().toLowerCase();
                const candidates = customers.filter(
                  (c) =>
                    c.id !== mergeState.primary.id &&
                    c.status !== 'archived' &&
                    (!mq || c.name.toLowerCase().includes(mq) || (c.phone || '').toLowerCase().includes(mq) || String(c.id).includes(mq)),
                );
                if (candidates.length === 0) {
                  return <p className={`p-3 text-center text-xs ${theme.textSecondary}`}>لا يوجد عملاء مطابقون للبحث</p>;
                }
                return candidates.map((c) => {
                  const selected = mergeState.targetId === String(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setMergeState({ ...mergeState, targetId: String(c.id) })}
                      className={`w-full min-h-[48px] px-3 py-2 text-right flex items-center justify-between gap-2 text-xs transition ${
                        selected
                          ? 'bg-[#0B3D2E] text-white'
                          : isDarkMode ? 'hover:bg-emerald-950/50' : 'hover:bg-emerald-50/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="font-bold truncate">{c.name}</p>
                        <p className={`text-[10px] font-mono ${selected ? 'text-emerald-100' : theme.textSecondary}`} dir="ltr">
                          #{c.id} {c.phone ? `• ${c.phone}` : ''}
                        </p>
                      </div>
                      <div className="text-left shrink-0 font-mono text-[10.5px]">
                        <p className={selected ? 'text-[#F3D892] font-bold' : c.total_debt > 0 ? 'text-red-500 font-bold' : 'text-emerald-600'}>
                          دين: {formatCurrency(c.total_debt)}
                        </p>
                        {(c.credit_balance || 0) > 0 && (
                          <p className={selected ? 'text-emerald-200' : 'text-teal-600 font-bold'}>
                            دائن: {formatCurrency(c.credit_balance || 0)}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                });
              })()}
            </div>
            {mergeState.targetId && (() => {
              const target = customers.find((c) => String(c.id) === mergeState.targetId);
              if (!target) return null;
              return (
                <div className={`rounded-xl border p-2.5 text-[11px] space-y-1 ${isDarkMode ? 'bg-amber-950/40 border-amber-800 text-amber-100' : 'bg-amber-50 border-amber-300 text-amber-950'}`}>
                  <p className="font-bold">معاينة ما قبل التأكيد:</p>
                  <p>الأساسي: <b>{mergeState.primary.name}</b> — دين {formatCurrency(mergeState.primary.total_debt)}{(mergeState.primary.credit_balance || 0) > 0 ? ` • دائن ${formatCurrency(mergeState.primary.credit_balance || 0)}` : ''}</p>
                  <p>سيُدمج: <b>{target.name}</b> — دين {formatCurrency(target.total_debt)}{(target.credit_balance || 0) > 0 ? ` • دائن ${formatCurrency(target.credit_balance || 0)}` : ''}</p>
                  <p className="font-bold pt-0.5">الإجمالي بعد الدمج: دين {formatCurrency(mergeState.primary.total_debt + target.total_debt)}{((mergeState.primary.credit_balance || 0) + (target.credit_balance || 0)) > 0 ? ` • دائن ${formatCurrency((mergeState.primary.credit_balance || 0) + (target.credit_balance || 0))}` : ''}</p>
                </div>
              );
            })()}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!mergeState.targetId}
                onClick={() => {
                  if (isRestricted) return;
                  try {
                    db.mergeCustomers(
                      storeId,
                      mergeState.primary.id,
                      Number(mergeState.targetId),
                      'دمج حساب مكرر من شاشة العملاء',
                    );
                    setMergeState(null);
                    load();
                    notify('تم دمج الحسابين ونقل جميع الفواتير والسندات والأرصدة');
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'تعذر دمج الحسابات');
                  }
                }}
                className="flex-1 min-h-[46px] bg-[#0B3D2E] hover:bg-[#093125] text-white py-2.5 rounded-xl text-sm font-bold transition disabled:opacity-50"
              >
                تأكيد الدمج
              </button>
              <button
                type="button"
                onClick={() => setMergeState(null)}
                className={`flex-1 min-h-[46px] border py-2.5 rounded-xl text-sm font-bold hover:bg-black/5 dark:hover:bg-white/5 transition ${theme.borderColor}`}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive Confirmation Modal */}
      {archiveConfirmCustomer && (
        <div
          data-modal-overlay="true" className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label="تأكيد أرشفة العميل"
        >
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border ${theme.borderColor} p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl`}>
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Archive className="w-4 h-4 text-amber-500" />
              <span>أرشفة العميل: {archiveConfirmCustomer.name}</span>
            </h3>
            {archiveConfirmCustomer.total_debt > 0 && (
              <div className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                isDarkMode ? 'bg-amber-950/60 border-amber-800 text-amber-200' : 'bg-amber-50 border-amber-300 text-amber-900'
              }`}>
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  تنبيه: لا يزال على العميل رصيد مستحق قدره {formatCurrency(archiveConfirmCustomer.total_debt)}.
                </span>
              </div>
            )}
            <p className={`text-xs ${theme.textSecondary}`}>
              سيتم إخفاء العميل من القائمة النشطة مع الاحتفاظ الكامل بجميع فواتيره وسنداته وإمكانية استعادته لاحقاً.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isRestricted) return;
                  db.archiveCustomer(storeId, archiveConfirmCustomer.id);
                  setArchiveConfirmCustomer(null);
                  load();
                  notify('تم نقل العميل إلى الأرشيف مع حفظ كافة سجلاته');
                }}
                className="flex-1 min-h-[46px] bg-amber-600 hover:bg-amber-700 text-white py-2.5 rounded-xl text-sm font-bold transition"
              >
                تأكيد الأرشفة
              </button>
              <button
                type="button"
                onClick={() => setArchiveConfirmCustomer(null)}
                className={`flex-1 min-h-[46px] border py-2.5 rounded-xl text-sm font-bold hover:bg-black/5 dark:hover:bg-white/5 transition ${theme.borderColor}`}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Safe Delete Confirmation Modal */}
      {deleteConfirmCustomer && (
        <div
          data-modal-overlay="true" className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto overscroll-contain"
          role="dialog"
          aria-modal="true"
          aria-label="تأكيد الحذف الآمن"
        >
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border ${theme.borderColor} p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl`}>
            <h3 className="font-bold text-sm flex items-center gap-2 text-red-500">
              <Trash2 className="w-4 h-4" />
              <span>حذف آمن — {deleteConfirmCustomer.name}</span>
            </h3>
            <p className={`text-xs ${theme.textSecondary}`}>
              هل أنت متأكد من حذف هذا العميل؟ يمنع النظام تلقائياً حذف أي عميل لديه فواتير أو سندات أو سجلات مالية لحماية البيانات.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isRestricted) return;
                  try {
                    db.deleteCustomerSafely(storeId, deleteConfirmCustomer.id);
                    setDeleteConfirmCustomer(null);
                    load();
                    notify('تم حذف العميل بأمان');
                  } catch (err) {
                    setDeleteConfirmCustomer(null);
                    notify(err instanceof Error ? err.message : 'تعذر الحذف');
                  }
                }}
                className="flex-1 min-h-[46px] bg-red-600 hover:bg-red-700 text-white py-2.5 rounded-xl text-sm font-bold transition"
              >
                تأكيد الحذف الآمن
              </button>
              <button
                type="button"
                onClick={() => setDeleteConfirmCustomer(null)}
                className={`flex-1 min-h-[46px] border py-2.5 rounded-xl text-sm font-bold hover:bg-black/5 dark:hover:bg-white/5 transition ${theme.borderColor}`}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-[60] bg-gray-950 text-white border border-[#C9A961]/60 text-xs font-bold px-4 py-2.5 rounded-2xl shadow-xl w-[92%] max-w-sm text-center"
        >
          {toast}
        </div>
      )}
    </div>
  );
};
