import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  CalendarDays,
  Clipboard,
  Package,
  Share2,
  TrendingUp,
  Wallet,
  AlertTriangle,
  Users,
  RefreshCw,
  FileSpreadsheet,
  Lock,
  Printer,
} from 'lucide-react';
import { db } from '../../../db/sqlite-simulation.ts';
import {
  buildSalesReportDocument,
  buildShiftCloseReportDocument,
  printUnifiedDocument,
} from '../../../services/printDocumentService.ts';
import type {
  Customer,
  DrawerCloseReportSnapshot,
  Expense,
  Product,
  ReturnItem,
  Sale,
  SaleItem,
} from '../../../types/index.ts';
import { formatCurrency } from '../../../utils/pureLogic.ts';
import {
  copyTextOffline,
  formatShareOutcomeToast,
  shareTextEverywhere,
} from '../../../utils/nativeServices.ts';
import { AnimatedNumber, MicroProgressBar } from '../../motion/MotionPrimitives.tsx';

interface ReportsScreenProps {
  storeId: number;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
}

interface ProductSales {
  id: number;
  name: string;
  qty: number;
  revenue: number;
}

const todayString = () => {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
};

const asDate = (value: string, end = false) => `${value}${end ? ' 23:59:59' : ' 00:00:00'}`;

export const ReportsScreen: React.FC<ReportsScreenProps> = ({ storeId, onNavigate }) => {
  const restriction = db.getStoreRestriction(storeId);
  const isRestricted = restriction.restricted;

  const [activeTab, setActiveTab] = useState<'summary' | 'drawer_reports'>('summary');
  const [fromDate, setFromDate] = useState(todayString);
  const [toDate, setToDate] = useState(todayString);
  const [sales, setSales] = useState<Sale[]>([]);
  const [returns, setReturns] = useState<ReturnItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [salesItems, setSalesItems] = useState<SaleItem[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [drawerReports, setDrawerReports] = useState<DrawerCloseReportSnapshot[]>([]);
  const [selectedDrawerReport, setSelectedDrawerReport] = useState<DrawerCloseReportSnapshot | null>(null);
  const [toast, setToast] = useState('');
  const [isWorking, setIsWorking] = useState(false);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2800);
  }, []);

  const loadReport = useCallback(() => {
    try {
      const start = asDate(fromDate);
      const end = asDate(toDate, true);
      const selectedSales = db.getSales(storeId).filter((sale) => sale.created_at >= start && sale.created_at <= end);
      const selectedReturns = db.getReturns(storeId).filter((item) => item.created_at >= start && item.created_at <= end);
      setSales(selectedSales);
      setReturns(selectedReturns);
      setProducts(db.getProducts(storeId));
      setCustomers(db.getCustomers(storeId));
      const relevantSaleIds = new Set([...selectedSales.map((sale) => sale.id), ...selectedReturns.map((item) => item.sale_id).filter((id): id is number => id !== null)]);
      setSalesItems([...relevantSaleIds].flatMap((saleId) => db.getSaleItems(saleId)));
      setExpenses(db.getExpenses(storeId).filter((expense) => expense.date >= fromDate && expense.date <= toDate));
      const closeReports = db.getDrawerCloseReports(storeId);
      setDrawerReports(closeReports);
      if (closeReports.length > 0 && !selectedDrawerReport) {
        setSelectedDrawerReport(closeReports[0]);
      }
    } catch (error) {
      console.error('تعذر تحميل التقرير', error);
      notify('تعذر تحميل بيانات التقرير');
    }
  }, [storeId, fromDate, toDate, notify, selectedDrawerReport]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const totals = useMemo(() => {
    const profit = db.getProfitReport(storeId, fromDate, toDate);
    return {
      salesAmount: profit.grossSalesRevenue,
      returnsAmount: profit.returnsRevenue,
      net: profit.netSalesRevenue,
      salesCost: profit.salesCOGS,
      returnedCost: profit.returnedCOGS,
      netCOGS: profit.netCOGS,
      grossProfit: profit.grossProfit,
      expensesAmount: profit.operatingExpenses,
      cashExpenses: profit.cashExpenses,
      nonCashExpenses: profit.nonCashExpenses,
      estimatedProfit: profit.netProfit,
      legacyEstimatedCostItemsCount: profit.legacyEstimatedCostItemsCount,
      damagedReturnsAmount: profit.damagedReturnsAmount,
      count: profit.invoiceCount,
    };
  }, [storeId, fromDate, toDate, sales, returns, products, salesItems, expenses]);

  const bestSellers = useMemo(() => {
    const map = new Map<number, ProductSales>();
    salesItems.filter((item) => sales.some((sale) => sale.id === item.sale_id)).forEach((item) => {
      const current = map.get(item.product_id) ?? {
        id: item.product_id,
        name: item.product_name || products.find((product) => product.id === item.product_id)?.name || `صنف #${item.product_id}`,
        qty: 0,
        revenue: 0,
      };
      current.qty += item.qty;
      current.revenue += item.qty * item.price;
      map.set(item.product_id, current);
    });
    return [...map.values()].sort((a, b) => b.qty - a.qty).slice(0, 7);
  }, [salesItems, products, sales]);

  const lowStock = useMemo(
    () => products.filter((product) => product.quantity <= product.min_stock).sort((a, b) => a.quantity - b.quantity),
    [products],
  );
  const debtors = useMemo(
    () => customers.filter((customer) => customer.total_debt > 0).sort((a, b) => b.total_debt - a.total_debt),
    [customers],
  );
  const debtTotal = debtors.reduce((sum, customer) => sum + customer.total_debt, 0);

  const reportText = useMemo(() => {
    const lines = [
      'تقرير المتجر',
      `الفترة: ${fromDate} — ${toDate}`,
      '',
      `عدد الفواتير: ${totals.count}`,
      `إجمالي المبيعات: ${formatCurrency(totals.salesAmount)}`,
      `إجمالي المرتجعات: ${formatCurrency(totals.returnsAmount)}`,
      `صافي المبيعات: ${formatCurrency(totals.net)}`,
      `صافي تكلفة البضاعة المباعة: ${formatCurrency(totals.netCOGS)}`,
      `مجمل الربح: ${formatCurrency(totals.grossProfit)}`,
      `المصروفات (نقدي ${formatCurrency(totals.cashExpenses)} / غير نقدي ${formatCurrency(totals.nonCashExpenses)}): ${formatCurrency(totals.expensesAmount)}`,
      `صافي الربح: ${formatCurrency(totals.estimatedProfit)}`,
      '',
      'أكثر المنتجات مبيعاً:',
      ...(bestSellers.length
        ? bestSellers.map((item, index) => `${index + 1}. ${item.name}: ${item.qty} وحدة (${formatCurrency(item.revenue)})`)
        : ['لا توجد مبيعات خلال الفترة']),
      '',
      'المخزون المنخفض:',
      ...(lowStock.length
        ? lowStock.map((product) => `• ${product.name}: متبقي ${product.quantity} ${product.unit_type} (الحد ${product.min_stock})`)
        : ['لا توجد أصناف منخفضة']),
      '',
      `مديونيات العملاء (الإجمالي ${formatCurrency(debtTotal)}):`,
      ...(debtors.length ? debtors.map((customer) => `• ${customer.name}: ${formatCurrency(customer.total_debt)}`) : ['لا توجد مديونيات']),
    ];
    return lines.join('\n');
  }, [fromDate, toDate, totals, bestSellers, lowStock, debtors, debtTotal]);

  const handleCopy = async (textToCopy = reportText) => {
    setIsWorking(true);
    try {
      const ok = await copyTextOffline(textToCopy);
      notify(ok ? 'تم نسخ التقرير إلى الحافظة (جاهز للمشاركة بدون إنترنت)' : 'تعذر النسخ؛ تحقق من إذن الحافظة');
    } finally {
      setIsWorking(false);
    }
  };

  const handleShare = async (textToShare = reportText, title = 'تقرير المتجر') => {
    setIsWorking(true);
    try {
      const outcome = await shareTextEverywhere(title, textToShare);
      notify(formatShareOutcomeToast(outcome, 'التقرير'));
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        notify('تعذرت المشاركة؛ تحقق من إذن الجهاز.');
      }
    } finally {
      setIsWorking(false);
    }
  };

  const handlePrintCurrentReport = async () => {
    setIsWorking(true);
    try {
      const storeName = db.findUserById(storeId)?.store_name || 'بقالتي برو';
      if (activeTab === 'drawer_reports' && selectedDrawerReport) {
        const res = await printUnifiedDocument(
          buildShiftCloseReportDocument({ storeName, report: selectedDrawerReport }),
        );
        notify(res.message);
        return;
      }
      const discountsTotal = sales.reduce((sum, s) => sum + (s.discount_amount || 0), 0);
      const res = await printUnifiedDocument(
        buildSalesReportDocument({
          storeName,
          fromDate,
          toDate,
          grossSales: totals.salesAmount,
          returnsAmount: totals.returnsAmount,
          netSales: totals.net,
          netCOGS: totals.netCOGS,
          grossProfit: totals.grossProfit,
          expensesAmount: totals.expensesAmount,
          netProfit: totals.estimatedProfit,
          invoiceCount: totals.count,
          discountsTotal,
          bestSellers: bestSellers.map((p) => ({ name: p.name, qty: p.qty, revenue: p.revenue })),
        }),
      );
      notify(res.message);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'تعذرت طباعة التقرير.');
    } finally {
      setIsWorking(false);
    }
  };

  const card = 'bp-lux-card rounded-2xl border border-[#e8e4d9] dark:border-emerald-800/70 bg-white dark:bg-[#18221E] text-gray-900 dark:text-gray-100 p-3 shadow-sm';
  const dateInput = 'mt-1 w-full rounded-xl border border-[#ddd8ca] dark:border-emerald-500/55 bg-white dark:bg-[#0D1613] px-3 py-2 text-xs font-mono font-semibold text-gray-900 dark:text-gray-100 outline-none focus:border-[#0B3D2E] dark:focus:border-[#C9A961]';

  return (
    <div dir="rtl" className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#f7f6f1] dark:bg-[#0F1715] text-gray-900 dark:text-gray-100">
      <header className="bp-brand-header flex items-center justify-between px-3 py-3 text-white shadow-md">
        <div className="flex items-center gap-2">
          <button onClick={() => onNavigate('dashboard')} aria-label="عودة" className="rounded-full p-1 hover:bg-white/10">
            <ArrowRight className="h-5 w-5" />
          </button>
          <div>
            <h1 className="text-sm font-bold">تقارير المتجر</h1>
            <p className="text-[10px] text-white/70">ملخص الأداء وتقارير إغلاق الدرج الثابتة</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isWorking}
            onClick={() => void handlePrintCurrentReport()}
            className="rounded-xl bg-white/15 px-2.5 py-2 hover:bg-white/25 text-[11px] font-bold flex items-center gap-1 disabled:opacity-40"
            aria-label="طباعة التقرير"
          >
            <Printer className="h-3.5 w-3.5 text-[#C9A961]" />
            <span>طباعة</span>
          </button>
          <button onClick={loadReport} className="rounded-xl bg-white/10 p-2 hover:bg-white/20" aria-label="تحديث">
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </header>

      {isRestricted && (
        <div className="bg-amber-800 text-white px-3 py-2 text-[11px] font-bold flex items-center gap-1.5">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>الحساب مقيد حالياً — يمكنك تصفح التقارير ومشاركة البيانات التاريخية.</span>
        </div>
      )}

      {/* Report Tabs */}
      <div className="grid grid-cols-2 gap-2 p-3 bg-white dark:bg-[#121D19] border-b border-[#e8e4d9] dark:border-emerald-800/70">
        <button
          type="button"
          onClick={() => setActiveTab('summary')}
          className={`bp-pressable py-2 rounded-xl text-xs font-bold transition ${
            activeTab === 'summary'
              ? 'bg-[#0B3D2E] text-white border border-[#C9A961]/50 shadow-xs'
              : 'bg-[#f7f6f1] dark:bg-[#18221E] text-gray-700 dark:text-gray-200 border border-transparent dark:border-emerald-900/60'
          }`}
        >
          ملخص الأداء والمخزون
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('drawer_reports')}
          className={`bp-pressable py-2 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 ${
            activeTab === 'drawer_reports'
              ? 'bg-[#0B3D2E] text-white border border-[#C9A961]/50 shadow-xs'
              : 'bg-[#f7f6f1] dark:bg-[#18221E] text-gray-700 dark:text-gray-200 border border-transparent dark:border-emerald-900/60'
          }`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5 text-[#C9A961]" />
          <span>تقارير إغلاق الدرج ({drawerReports.length})</span>
        </button>
      </div>

      {toast && (
        <div role="status" className="bp-scale-pop mx-3 mt-2 rounded-xl bg-gray-900 px-3 py-2 text-center text-xs font-bold text-white shadow-lg">
          {toast}
        </div>
      )}

      {activeTab === 'summary' ? (
        <main key="summary-tab" className="bp-enter-up flex-1 space-y-3 overflow-y-auto p-3 pb-5">
          <section className={`${card} grid grid-cols-2 gap-3`}>
            <label className="text-[11px] font-bold text-gray-600 dark:text-gray-300">
              من تاريخ
              <input aria-label="من تاريخ" type="date" value={fromDate} max={toDate} onChange={(event) => setFromDate(event.target.value)} className={dateInput} />
            </label>
            <label className="text-[11px] font-bold text-gray-600 dark:text-gray-300">
              إلى تاريخ
              <input aria-label="إلى تاريخ" type="date" value={toDate} min={fromDate} onChange={(event) => setToDate(event.target.value)} className={dateInput} />
            </label>
          </section>

          <section key={`${fromDate}-${toDate}`} className="grid grid-cols-2 gap-2">
            <MetricCard title="إجمالي المبيعات" numericValue={totals.salesAmount} value={formatCurrency(totals.salesAmount)} icon={<BarChart3 className="h-4 w-4" />} tone="green" delayIndex={0} />
            <MetricCard title="إجمالي المرتجعات" numericValue={totals.returnsAmount} value={formatCurrency(totals.returnsAmount)} icon={<RefreshCw className="h-4 w-4" />} tone="red" delayIndex={1} />
            <MetricCard title="مجمل الربح" numericValue={totals.grossProfit} value={formatCurrency(totals.grossProfit)} icon={<Wallet className="h-4 w-4" />} tone="blue" delayIndex={2} />
            <MetricCard title="صافي الربح" numericValue={totals.estimatedProfit} value={formatCurrency(totals.estimatedProfit)} icon={<TrendingUp className="h-4 w-4" />} tone="gold" delayIndex={3} />
          </section>
          <div className="grid grid-cols-2 gap-2">
            <div className={`${card} flex items-center justify-between`}>
              <span className="text-[10px] font-semibold text-gray-600 dark:text-gray-300">صافي المبيعات</span>
              <span className="text-xs font-extrabold font-mono text-sky-700 dark:text-sky-300">{formatCurrency(totals.net)}</span>
            </div>
            <div className={`${card} flex items-center justify-between`}>
              <span className="text-[10px] font-semibold text-gray-600 dark:text-gray-300">المصروفات (نقدي/غير نقدي)</span>
              <span className="text-[10px] font-extrabold font-mono text-amber-700 dark:text-amber-300">{formatCurrency(totals.cashExpenses)} / {formatCurrency(totals.nonCashExpenses)}</span>
            </div>
          </div>
          {totals.legacyEstimatedCostItemsCount > 0 && (
            <div className="rounded-xl border border-amber-300/70 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-[10px] font-bold text-amber-800 dark:text-amber-200">
              ملاحظة: يوجد {totals.legacyEstimatedCostItemsCount} بند مبيع قديم بدون تكلفة تاريخية مسجلة، وتم تقديره بتكلفة الصنف الحالية.
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className={`${card} bp-pressable flex items-center justify-between`}>
              <span className="text-[11px] font-semibold text-gray-600 dark:text-gray-300">عدد الفواتير</span>
              <span className="text-lg font-extrabold font-mono text-[#0B3D2E] dark:text-[#E5C878]">
                <AnimatedNumber value={totals.count} formatter={(v) => String(Math.round(v))} />
              </span>
            </div>
            <div className={`${card} bp-pressable flex items-center justify-between`}>
              <span className="text-[11px] font-semibold text-gray-600 dark:text-gray-300">قيمة المديونيات</span>
              <span className="text-sm font-extrabold font-mono text-[#8B2E2E] dark:text-red-300">
                <AnimatedNumber value={debtTotal} formatter={formatCurrency} />
              </span>
            </div>
          </div>

          <section className={card}>
            <SectionTitle icon={<Package className="h-4 w-4" />} title="أكثر المنتجات مبيعاً" subtitle="مرتبة حسب الكمية المباعة" />
            {bestSellers.length ? (
              <div className="mt-2 divide-y divide-gray-100 dark:divide-emerald-900/50">
                {bestSellers.map((item, index) => {
                  const maxQty = bestSellers[0]?.qty || 1;
                  return (
                    <div key={item.id} className="bp-stagger-card py-2 space-y-1" style={{ '--bp-delay': `${index * 24}ms` } as React.CSSProperties}>
                      <div className="flex items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#edf4ef] text-[10px] font-extrabold text-[#0B3D2E] dark:text-[#E5C878]">
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-xs font-semibold">{item.name}</span>
                        <span className="text-left text-[10px] text-gray-500 dark:text-gray-400">{item.qty} وحدة</span>
                        <span className="min-w-[68px] text-left text-[10px] font-bold">{formatCurrency(item.revenue)}</span>
                      </div>
                      <MicroProgressBar percent={item.qty / Math.max(maxQty, 1)} tone={index === 0 ? 'gold' : 'emerald'} delayIndex={index} />
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyText>لا توجد مبيعات في هذه الفترة</EmptyText>
            )}
          </section>

          <section className={card}>
            <SectionTitle icon={<AlertTriangle className="h-4 w-4" />} title="مخزون منخفض" subtitle={`${lowStock.length} أصناف عند الحد الأدنى أو أقل`} />
            {lowStock.length ? (
              <div className="mt-2 space-y-1.5">
                {lowStock.slice(0, 8).map((product) => (
                  <div key={product.id} className="flex items-center justify-between rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200/70 dark:border-amber-700/50 px-2.5 py-2">
                    <span className="truncate text-xs font-semibold">{product.name}</span>
                    <span className="mr-2 shrink-0 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                      {product.quantity} / {product.min_stock} {product.unit_type}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyText>المخزون بحالة جيدة</EmptyText>
            )}
          </section>

          <section className={card}>
            <SectionTitle icon={<Users className="h-4 w-4" />} title="مديونيات العملاء" subtitle={`${debtors.length} عملاء لديهم رصيد مستحق`} />
            {debtors.length ? (
              <div className="mt-2 divide-y divide-gray-100 dark:divide-emerald-900/50">
                {debtors.slice(0, 10).map((customer) => (
                  <div key={customer.id} className="flex items-center justify-between py-2">
                    <span className="truncate text-xs font-semibold">{customer.name}</span>
                    <span className="mr-2 shrink-0 text-xs font-extrabold text-[#8B2E2E]">{formatCurrency(customer.total_debt)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyText>لا توجد مديونيات مستحقة</EmptyText>
            )}
          </section>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              onClick={() => void handleCopy()}
              disabled={isWorking}
              className="bp-pressable flex items-center justify-center gap-2 rounded-xl border border-[#0B3D2E] dark:border-[#C9A961]/70 bg-white dark:bg-[#18221E] px-3 py-2.5 text-xs font-bold text-[#0B3D2E] dark:text-[#E5C878] disabled:opacity-40"
            >
              <Clipboard className="h-4 w-4" />
              نسخ التقرير
            </button>
            <button
              onClick={() => void handleShare()}
              disabled={isWorking}
              className="bp-pressable flex items-center justify-center gap-2 rounded-xl bg-[#0B3D2E] px-3 py-2.5 text-xs font-bold text-white shadow-sm disabled:opacity-40"
            >
              <Share2 className="h-4 w-4" />
              مشاركة التقرير
            </button>
          </div>
          <p className="text-center text-[10px] leading-relaxed text-gray-500 dark:text-gray-400">
            <CalendarDays className="ml-1 inline h-3 w-3" />
            الربح تقديري؛ يعتمد سجلات التكلفة التاريخية المتاحة، ويخصم مصروفات الفترة والمرتجعات. السجلات القديمة التي لا تتضمن تكلفة وقت البيع تستخدم التكلفة الحالية.
          </p>
        </main>
      ) : (
        <main key="drawer-tab" className="bp-enter-up flex-1 space-y-3 overflow-y-auto p-3 pb-5">
          {drawerReports.length === 0 ? (
            <div className={`${card} py-10 text-center`}>
              <FileSpreadsheet className="w-10 h-10 text-gray-400 mx-auto mb-2" />
              <p className="text-xs font-bold text-gray-500 dark:text-gray-400">لا توجد تقارير إغلاق درج محفوظة بعد.</p>
              <p className="text-[11px] text-gray-400 mt-1">عند إغلاق أي وردية من الرئيسية يُحفظ التقرير هنا تلقائياً بصورة ثابتة.</p>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                {drawerReports.map((rep) => (
                  <button
                    key={rep.id}
                    type="button"
                    onClick={() => setSelectedDrawerReport(rep)}
                    className={`w-full text-right rounded-2xl border p-3 transition ${
                      selectedDrawerReport?.id === rep.id ? 'border-[#0B3D2E] dark:border-[#C9A961] bg-emerald-50/70 dark:bg-emerald-950/50' : 'border-[#e8e4d9] dark:border-emerald-800/70 bg-white dark:bg-[#18221E]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-[#0B3D2E] dark:text-[#E5C878]">
                        تقرير إغلاق وردية #{rep.shift_id} — {rep.operator_name}
                      </span>
                      <span className="text-[10px] font-mono text-gray-500 dark:text-gray-400">{rep.closing_at.replace('T', ' ').slice(0, 16)}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] font-mono">
                      <span>المبيعات: {formatCurrency(rep.total_sales_volume)}</span>
                      <span className="font-bold text-emerald-700">الدرج الفعلي: {formatCurrency(rep.closing_amount)}</span>
                    </div>
                  </button>
                ))}
              </div>

              {selectedDrawerReport && (
                <section className={`${card} space-y-3 border-2 border-[#C9A961]`}>
                  <div className="flex items-center justify-between border-b pb-2">
                    <div>
                      <h3 className="text-xs font-extrabold text-[#0B3D2E] dark:text-[#E5C878]">
                        نسخة التقرير الثابتة (للقراءة فقط) — وردية #{selectedDrawerReport.shift_id}
                      </h3>
                      <p className="text-[10px] text-gray-500 font-mono">
                        الموظف: {selectedDrawerReport.operator_name} | الإغلاق: {selectedDrawerReport.closing_at.replace('T', ' ').slice(0, 19)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isWorking}
                        onClick={() => void handlePrintCurrentReport()}
                        className="rounded-xl bg-emerald-700 text-white px-2.5 py-1.5 text-xs font-bold flex items-center gap-1 disabled:opacity-40"
                      >
                        <Printer className="w-3.5 h-3.5 text-[#C9A961]" />
                        <span>طباعة</span>
                      </button>
                      <button
                        type="button"
                        disabled={isWorking}
                        onClick={() => void handleShare(selectedDrawerReport.report_text, `تقرير إغلاق وردية #${selectedDrawerReport.shift_id}`)}
                        className="rounded-xl bg-[#0B3D2E] text-white px-3 py-1.5 text-xs font-bold flex items-center gap-1 disabled:opacity-40"
                      >
                        <Share2 className="w-3.5 h-3.5 text-[#C9A961]" />
                        <span>مشاركة التقرير</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs font-mono bg-[#f7f6f1] dark:bg-[#0D1613] border border-transparent dark:border-emerald-800/60 rounded-xl p-2.5">
                    <div>رصيد الفتح: {formatCurrency(selectedDrawerReport.opening_amount)}</div>
                    <div>مقبوض نقدي: {formatCurrency(selectedDrawerReport.total_cash_sales)}</div>
                    <div>مبيعات آجلة: {formatCurrency(selectedDrawerReport.total_credit_sales)}</div>
                    <div>مبيعات شبكة: {formatCurrency(selectedDrawerReport.total_network_sales)}</div>
                    <div>تحويل بنكي: {formatCurrency(selectedDrawerReport.total_bank_sales ?? 0)}</div>
                    <div>مرتجعات (نقدي/الكل): {formatCurrency(selectedDrawerReport.cash_returns_amount ?? selectedDrawerReport.total_returns_amount)} / {formatCurrency(selectedDrawerReport.total_returns_amount)}</div>
                    <div>مصروفات (نقدي/الكل): {formatCurrency(selectedDrawerReport.cash_expenses_amount ?? selectedDrawerReport.total_expenses_amount)} / {formatCurrency(selectedDrawerReport.total_expenses_amount)}</div>
                    <div>النقد المتوقع: {formatCurrency(selectedDrawerReport.expected_cash)}</div>
                    <div>الإغلاق الفعلي: {formatCurrency(selectedDrawerReport.closing_amount)}</div>
                    <div className={selectedDrawerReport.cash_variance < 0 ? 'text-red-700 font-bold' : 'text-emerald-700 font-bold'}>
                      الفرق: {formatCurrency(selectedDrawerReport.cash_variance)}
                    </div>
                  </div>

                  <pre className="whitespace-pre-wrap text-[11px] font-mono bg-gray-50 dark:bg-[#0D1613] border dark:border-emerald-800/60 text-gray-900 dark:text-gray-100 rounded-xl p-2.5 leading-relaxed">
                    {selectedDrawerReport.report_text}
                  </pre>
                </section>
              )}
            </>
          )}
        </main>
      )}
    </div>
  );
};

const MetricCard: React.FC<{
  title: string;
  value: string;
  numericValue?: number;
  icon: React.ReactNode;
  tone: 'green' | 'red' | 'blue' | 'gold';
  delayIndex?: number;
}> = ({
  title,
  value,
  numericValue,
  icon,
  tone,
  delayIndex = 0,
}) => {
  const styles = {
    green: 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300',
    red: 'bg-rose-50 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300',
    blue: 'bg-sky-50 dark:bg-sky-950/70 text-sky-800 dark:text-sky-300',
    gold: 'bg-amber-50 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300',
  };
  return (
    <div
      className="bp-stagger-card bp-pressable rounded-2xl border border-[#e8e4d9] dark:border-emerald-800/70 bg-white dark:bg-[#18221E] p-3 shadow-sm"
      style={{ '--bp-delay': `${delayIndex * 28}ms` } as React.CSSProperties}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold text-gray-500 dark:text-gray-400">{title}</span>
        <span className={`rounded-lg p-1.5 ${styles[tone]}`}>{icon}</span>
      </div>
      <div className="mt-2 text-sm font-extrabold font-mono text-gray-900 dark:text-gray-100">
        {typeof numericValue === 'number' ? <AnimatedNumber value={numericValue} formatter={formatCurrency} /> : value}
      </div>
    </div>
  );
};

const SectionTitle: React.FC<{ icon: React.ReactNode; title: string; subtitle: string }> = ({ icon, title, subtitle }) => (
  <div className="flex items-center gap-2">
    <span className="rounded-lg bg-[#f3f0e7] dark:bg-emerald-950/70 p-1.5 text-[#0B3D2E] dark:text-[#E5C878]">{icon}</span>
    <div>
      <h2 className="text-xs font-extrabold">{title}</h2>
      <p className="text-[10px] text-gray-500 dark:text-gray-400">{subtitle}</p>
    </div>
  </div>
);
const EmptyText: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="py-4 text-center text-[11px] text-gray-400">{children}</p>
);
