import { Capacitor } from '@capacitor/core';
import type {
  Customer,
  CustomerPayment,
  DrawerCloseReportSnapshot,
  Expense,
  Product,
  ReturnItem,
  Sale,
  SaleItem,
} from '../types/index.ts';
import { formatCurrency } from '../utils/pureLogic.ts';
import { db } from '../db/sqlite-simulation.ts';
import {
  type BluetoothActionDeps,
  printReceiptOverBluetooth,
  systemPrintReceipt,
  translateBluetoothError,
} from './bluetoothPrinter.ts';

export type PrintableDocumentKind =
  | 'sale_invoice'
  | 'payment_voucher'
  | 'debt_voucher'
  | 'customer_statement'
  | 'cash_voucher'
  | 'expense_voucher'
  | 'shift_close_report'
  | 'sales_report'
  | 'inventory_report'
  | 'customers_report'
  | 'return_receipt';

export interface UnifiedPrintDocument {
  kind: PrintableDocumentKind;
  title: string;
  jobName: string;
  text: string;
  barcodeText?: string;
  qrText?: string;
  cutPaper?: boolean;
  openDrawer?: boolean;
  copies?: number;
  widthMm?: 58 | 80;
}

export interface UnifiedPrintResult {
  ok: boolean;
  mode: 'bluetooth' | 'native_print' | 'browser_print';
  message: string;
}

const sep = (widthMm: 58 | 80) => (widthMm === 80 ? '========================================' : '================================');
const dash = (widthMm: 58 | 80) => (widthMm === 80 ? '----------------------------------------' : '--------------------------------');

function resolvePaperWidth(override?: 58 | 80): 58 | 80 {
  if (override === 80 || override === 58) return override;
  return db.getSharedPreferences().receipt_width_mm === '80' ? 80 : 58;
}

function resolveStoreName(storeName?: string): string {
  if (storeName && storeName.trim()) return storeName.trim();
  const active = db.getSharedPreferences().store_id;
  if (active) {
    const user = db.findUserById(active);
    if (user?.store_name) return user.store_name;
  }
  return 'بقالتي برو';
}

function resolveFooter(): string {
  return db.getSharedPreferences().receipt_footer?.trim() || 'شكراً لتسوقكم معنا ونسعد بخدمتكم دائماً';
}

export function buildSaleReceiptDocument(params: {
  storeName: string;
  saleId: number;
  items: SaleItem[];
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  discountAmount?: number;
  paymentType: string;
  customerName?: string;
  dateStr: string;
  isCopy?: boolean;
  copies?: number;
  widthMm?: 58 | 80;
  cutPaper?: boolean;
  openDrawer?: boolean;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const lines = [
    sep(widthMm),
    params.storeName,
    params.isCopy ? '*** نسخة إضافية من الفاتورة ***' : 'فاتورة مبيعات',
    `رقم الفاتورة: #${params.saleId}`,
    `التاريخ: ${params.dateStr}`,
    ...(params.customerName ? [`العميل: ${params.customerName}`] : []),
    dash(widthMm),
    'الصنف | الكمية × السعر | المجموع',
    ...params.items.map(
      (item) =>
        `${item.product_name || `صنف #${item.product_id}`} | ${item.qty} × ${item.price} | ${formatCurrency(item.qty * item.price)}`,
    ),
    dash(widthMm),
    ...(params.discountAmount && params.discountAmount > 0
      ? [`الخصم: ${formatCurrency(params.discountAmount)}`]
      : []),
    `الإجمالي: ${formatCurrency(params.totalAmount)}`,
    `المدفوع: ${formatCurrency(params.paidAmount)}`,
    ...(params.remainingAmount > 0 ? [`المتبقي (آجل): ${formatCurrency(params.remainingAmount)}`] : []),
    `طريقة الدفع: ${params.paymentType}`,
    dash(widthMm),
    resolveFooter(),
    sep(widthMm),
  ];
  return {
    kind: 'sale_invoice',
    title: `فاتورة مبيعات #${params.saleId}`,
    jobName: `فاتورة #${params.saleId} - ${params.storeName}`,
    text: lines.join('\n'),
    barcodeText: `INV-${params.saleId}`,
    copies: params.copies ?? 1,
    widthMm,
    cutPaper: params.cutPaper,
    openDrawer: params.openDrawer,
  };
}

export function buildPaymentVoucherDocument(params: {
  storeName?: string;
  payment: CustomerPayment;
  customerName: string;
  customerPhone?: string;
  balanceBefore?: number;
  balanceAfter?: number;
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const p = params.payment;
  const lines = [
    sep(widthMm),
    storeName,
    'سند قبض / تسديد دين',
    `رقم السند: PAY-${String(p.id).padStart(6, '0')}`,
    `التاريخ: ${p.created_at}`,
    dash(widthMm),
    `العميل: ${params.customerName}`,
    ...(params.customerPhone ? [`الهاتف: ${params.customerPhone}`] : []),
    `المبلغ المقبوض: ${formatCurrency(p.amount)}`,
    `طريقة الدفع: ${p.method || 'نقداً'}`,
    ...(params.balanceBefore !== undefined ? [`الرصيد قبل السند: ${formatCurrency(params.balanceBefore)}`] : []),
    ...(params.balanceAfter !== undefined ? [`المتبقي بعد السند: ${formatCurrency(params.balanceAfter)}`] : []),
    ...(p.notes ? [`ملاحظة: ${p.notes}`] : []),
    dash(widthMm),
    resolveFooter(),
    sep(widthMm),
  ];
  return {
    kind: 'payment_voucher',
    title: `سند قبض #${p.id}`,
    jobName: `سند قبض PAY-${p.id} - ${params.customerName}`,
    text: lines.join('\n'),
    barcodeText: `PAY-${p.id}`,
    widthMm,
  };
}

export function buildCustomerStatementDocument(params: {
  storeName?: string;
  customer: Customer;
  sales: Sale[];
  payments: CustomerPayment[];
  returns?: ReturnItem[];
  totalSalesAmount: number;
  totalPaidAmount: number;
  remainingDebt: number;
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const recentSales = params.sales.slice(0, 20);
  const recentPayments = params.payments.slice(0, 20);
  const lines = [
    sep(widthMm),
    storeName,
    'كشف حساب عميل',
    `العميل: ${params.customer.name}`,
    ...(params.customer.phone ? [`الهاتف: ${params.customer.phone}`] : []),
    `تاريخ الكشف: ${new Date().toLocaleString('ar-YE')}`,
    dash(widthMm),
    `إجمالي المشتريات: ${formatCurrency(params.totalSalesAmount)}`,
    `إجمالي المدفوعات: ${formatCurrency(params.totalPaidAmount)}`,
    `الرصيد المستحق (دين): ${formatCurrency(params.remainingDebt)}`,
    ...(params.customer.opening_balance
      ? [`رصيد افتتاحي: ${formatCurrency(params.customer.opening_balance)}`]
      : []),
    ...(recentSales.length > 0
      ? [
          dash(widthMm),
          'آخر الفواتير:',
          ...recentSales.map(
            (s) => `#${s.id} | ${s.created_at.slice(0, 10)} | ${formatCurrency(s.total_amount)} (متبقي: ${formatCurrency(s.remaining_amount)})`,
          ),
        ]
      : []),
    ...(recentPayments.length > 0
      ? [
          dash(widthMm),
          'آخر سندات القبض:',
          ...recentPayments.map(
            (p) => `PAY-${p.id} | ${p.created_at.slice(0, 10)} | ${formatCurrency(p.amount)} (${p.method || 'نقداً'})`,
          ),
        ]
      : []),
    ...(params.returns && params.returns.length > 0
      ? [
          dash(widthMm),
          'المرتجعات المعتمدة:',
          ...params.returns.slice(0, 10).map((r) => `RET-${r.id} | ${formatCurrency(r.amount)}`),
        ]
      : []),
    dash(widthMm),
    resolveFooter(),
    sep(widthMm),
  ];
  return {
    kind: 'customer_statement',
    title: `كشف حساب - ${params.customer.name}`,
    jobName: `كشف حساب ${params.customer.name}`,
    text: lines.join('\n'),
    barcodeText: `CUST-${params.customer.id}`,
    widthMm,
  };
}

export function buildExpenseVoucherDocument(params: {
  storeName?: string;
  expense: Expense;
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const e = params.expense;
  const lines = [
    sep(widthMm),
    storeName,
    'سند صرف / مصروف',
    `رقم السند: EXP-${String(e.id).padStart(6, '0')}`,
    `التاريخ: ${e.date}`,
    dash(widthMm),
    `التصنيف: ${e.category}`,
    `المبلغ: ${formatCurrency(e.amount)}`,
    `طريقة الدفع: ${e.payment_method}`,
    ...(e.payee ? [`المستفيد: ${e.payee}`] : []),
    ...(e.reference ? [`المرجع: ${e.reference}`] : []),
    ...(e.notes ? [`ملاحظات: ${e.notes}`] : []),
    dash(widthMm),
    resolveFooter(),
    sep(widthMm),
  ];
  return {
    kind: 'expense_voucher',
    title: `سند مصروف EXP-${e.id}`,
    jobName: `سند مصروف EXP-${e.id} - ${storeName}`,
    text: lines.join('\n'),
    barcodeText: `EXP-${e.id}`,
    widthMm,
  };
}

export function buildExpensesSummaryReportDocument(params: {
  storeName?: string;
  expenses: Expense[];
  fromDate?: string;
  toDate?: string;
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const total = params.expenses.reduce((sum, item) => sum + item.amount, 0);
  const lines = [
    sep(widthMm),
    storeName,
    'تقرير المصروفات وسندات الصرف',
    `الفترة: ${params.fromDate || 'البداية'} إلى ${params.toDate || 'اليوم'}`,
    `عدد السندات: ${params.expenses.length}`,
    dash(widthMm),
    ...params.expenses.slice(0, 30).map((e) => `${e.date} | ${e.category} | ${formatCurrency(e.amount)}`),
    dash(widthMm),
    `إجمالي المصروفات: ${formatCurrency(total)}`,
    sep(widthMm),
  ];
  return {
    kind: 'cash_voucher',
    title: 'تقرير المصروفات',
    jobName: `تقرير المصروفات - ${storeName}`,
    text: lines.join('\n'),
    widthMm,
  };
}

export function buildSalesReportDocument(params: {
  storeName?: string;
  fromDate: string;
  toDate: string;
  grossSales: number;
  returnsAmount: number;
  netSales: number;
  netCOGS: number;
  grossProfit: number;
  expensesAmount: number;
  netProfit: number;
  invoiceCount: number;
  discountsTotal?: number;
  bestSellers?: Array<{ name: string; qty: number; revenue: number }>;
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const lines = [
    sep(widthMm),
    storeName,
    'تقرير المبيعات والأرباح',
    `من: ${params.fromDate} إلى: ${params.toDate}`,
    `عدد الفواتير: ${params.invoiceCount}`,
    dash(widthMm),
    `إجمالي المبيعات: ${formatCurrency(params.grossSales)}`,
    `المرتجعات: ${formatCurrency(params.returnsAmount)}`,
    `صافي المبيعات: ${formatCurrency(params.netSales)}`,
    ...(params.discountsTotal && params.discountsTotal > 0
      ? [`إجمالي الخصومات: ${formatCurrency(params.discountsTotal)}`]
      : []),
    `تكلفة البضاعة المباعة: ${formatCurrency(params.netCOGS)}`,
    `مجمل الربح: ${formatCurrency(params.grossProfit)}`,
    `المصروفات التشغيلية: ${formatCurrency(params.expensesAmount)}`,
    dash(widthMm),
    `صافي الربح التقديري: ${formatCurrency(params.netProfit)}`,
    ...(params.bestSellers && params.bestSellers.length > 0
      ? [
          dash(widthMm),
          'الأكثر مبيعاً:',
          ...params.bestSellers.slice(0, 7).map((p) => `${p.name} | ${p.qty} | ${formatCurrency(p.revenue)}`),
        ]
      : []),
    sep(widthMm),
  ];
  return {
    kind: 'sales_report',
    title: `تقرير المبيعات (${params.fromDate})`,
    jobName: `تقرير مبيعات ${params.fromDate} - ${storeName}`,
    text: lines.join('\n'),
    widthMm,
  };
}

export function buildShiftCloseReportDocument(params: {
  storeName?: string;
  report: DrawerCloseReportSnapshot;
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const r = params.report;
  const lines = [
    sep(widthMm),
    storeName,
    'تقرير إغلاق الصندوق (Z-Report)',
    `رقم الوردية: #${r.shift_id}`,
    `الموظف: ${r.operator_name}`,
    `الإغلاق: ${r.closing_at.replace('T', ' ').slice(0, 19)}`,
    dash(widthMm),
    `الرصيد الافتتاحي: ${formatCurrency(r.opening_amount)}`,
    `مبيعات نقدية: ${formatCurrency(r.total_cash_sales)}`,
    `مبيعات آجلة: ${formatCurrency(r.total_credit_sales)}`,
    `مبيعات شبكة: ${formatCurrency(r.total_network_sales)}`,
    `تحويل بنكي: ${formatCurrency(r.total_bank_sales ?? 0)}`,
    `تحصيل ديون نقداً: ${formatCurrency(r.cash_payments)}`,
    `مرتجعات نقدية: ${formatCurrency(r.cash_returns_amount ?? r.total_returns_amount)}`,
    `مصروفات نقدية: ${formatCurrency(r.cash_expenses_amount ?? r.total_expenses_amount)}`,
    dash(widthMm),
    `المتوقع في الدرج: ${formatCurrency(r.expected_cash)}`,
    `الفعلي المعدود: ${formatCurrency(r.closing_amount)}`,
    `الفرق (عجز/زيادة): ${formatCurrency(r.cash_variance)}`,
    sep(widthMm),
  ];
  return {
    kind: 'shift_close_report',
    title: `إغلاق الصندوق #${r.shift_id}`,
    jobName: `تقرير إغلاق الصندوق #${r.shift_id}`,
    text: lines.join('\n'),
    barcodeText: `SHIFT-${r.shift_id}`,
    widthMm,
  };
}

export function buildInventoryReportDocument(params: {
  storeName?: string;
  products: Product[];
  mode?: 'all' | 'low_stock' | 'expired';
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const today = new Date().toISOString().slice(0, 10);
  const filtered = params.products.filter((p) => {
    if (params.mode === 'low_stock') return p.quantity <= p.min_stock;
    if (params.mode === 'expired') return Boolean(p.expiry_date && p.expiry_date <= today);
    return true;
  });
  const totalCostValue = filtered.reduce((sum, p) => sum + p.cost_price * p.quantity, 0);
  const totalSaleValue = filtered.reduce((sum, p) => sum + p.sale_price * p.quantity, 0);
  const heading =
    params.mode === 'low_stock'
      ? 'تقرير النواقص في المخزون'
      : params.mode === 'expired'
        ? 'تقرير الأصناف المنتهية الصلاحية'
        : 'تقرير المخزون والجرد الحالي';
  const lines = [
    sep(widthMm),
    storeName,
    heading,
    `التاريخ: ${new Date().toLocaleString('ar-YE')}`,
    `عدد الأصناف: ${filtered.length}`,
    dash(widthMm),
    ...filtered.slice(0, 40).map((p) => `${p.name} | كمية: ${p.quantity} | سعر: ${formatCurrency(p.sale_price)}`),
    dash(widthMm),
    `قيمة التكلفة: ${formatCurrency(totalCostValue)}`,
    `قيمة البيع: ${formatCurrency(totalSaleValue)}`,
    sep(widthMm),
  ];
  return {
    kind: 'inventory_report',
    title: heading,
    jobName: `${heading} - ${storeName}`,
    text: lines.join('\n'),
    widthMm,
  };
}

export function buildCustomersSummaryReportDocument(params: {
  storeName?: string;
  customers: Customer[];
  widthMm?: 58 | 80;
}): UnifiedPrintDocument {
  const widthMm = resolvePaperWidth(params.widthMm);
  const storeName = resolveStoreName(params.storeName);
  const totalDebt = params.customers.reduce((sum, c) => sum + Math.max(0, c.total_debt || 0), 0);
  const totalCredit = params.customers.reduce((sum, c) => sum + Math.max(0, c.credit_balance || 0), 0);
  const lines = [
    sep(widthMm),
    storeName,
    'تقرير العملاء والديون',
    `التاريخ: ${new Date().toLocaleString('ar-YE')}`,
    `عدد العملاء: ${params.customers.length}`,
    dash(widthMm),
    ...params.customers
      .slice()
      .sort((a, b) => (b.total_debt || 0) - (a.total_debt || 0))
      .slice(0, 40)
      .map((c) => `${c.name} | دين: ${formatCurrency(Math.max(0, c.total_debt || 0))}`),
    dash(widthMm),
    `إجمالي الديون المستحقة: ${formatCurrency(totalDebt)}`,
    ...(totalCredit > 0 ? [`إجمالي الأرصدة الدائنة: ${formatCurrency(totalCredit)}`] : []),
    sep(widthMm),
  ];
  return {
    kind: 'customers_report',
    title: 'تقرير العملاء والديون',
    jobName: `تقرير العملاء - ${storeName}`,
    text: lines.join('\n'),
    widthMm,
  };
}

/**
 * Single unified offline execution entrypoint for ALL Baqalati Pro documents.
 * Uses Bluetooth Classic SPP/RFCOMM (or BLE) directly on Android when a printer is configured,
 * and falls back cleanly to Android PrintManager / browser print when no thermal printer is bound.
 */
export async function printUnifiedDocument(
  doc: UnifiedPrintDocument,
  deps?: BluetoothActionDeps & { printerAddress?: string },
): Promise<UnifiedPrintResult> {
  const prefs = db.getSharedPreferences();
  const printerAddress =
    deps && 'printerAddress' in deps
      ? (deps.printerAddress || '').trim()
      : (prefs.thermal_printer_address || '').trim();
  const widthMm: 58 | 80 = doc.widthMm ?? (prefs.receipt_width_mm === '80' ? 80 : 58);
  const isNative = deps?.isNative !== undefined ? deps.isNative : Capacitor.isNativePlatform();

  if (!printerAddress) {
    const res = await systemPrintReceipt(
      { text: `${doc.text}\n`, jobName: doc.jobName, widthMm },
      deps,
    );
    return {
      ok: res.ok,
      mode: res.mode,
      message: res.message,
    };
  }

  try {
    await printReceiptOverBluetooth(printerAddress, `${doc.text}\n`, {
      ...deps,
      widthMm,
      cutPaper: doc.cutPaper,
      openDrawer: doc.openDrawer,
      copies: doc.copies,
      barcodeText: doc.barcodeText,
      qrText: doc.qrText,
      boldHeader: true,
    });
    return {
      ok: true,
      mode: 'bluetooth',
      message: `تم إرسال «${doc.title}» فعلياً إلى الطابعة الحرارية.`,
    };
  } catch (err) {
    if (!isNative) {
      const res = await systemPrintReceipt(
        { text: `${doc.text}\n`, jobName: doc.jobName, widthMm },
        deps,
      );
      return {
        ok: res.ok,
        mode: res.mode,
        message: res.message,
      };
    }
    throw new Error(translateBluetoothError(err));
  }
}
