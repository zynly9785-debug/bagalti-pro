import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomerStatementDocument,
  buildCustomersSummaryReportDocument,
  buildExpensesSummaryReportDocument,
  buildExpenseVoucherDocument,
  buildInventoryReportDocument,
  buildPaymentVoucherDocument,
  buildSaleReceiptDocument,
  buildSalesReportDocument,
  buildShiftCloseReportDocument,
  printUnifiedDocument,
} from './printDocumentService.ts';
import type {
  Customer,
  CustomerPayment,
  DrawerCloseReportSnapshot,
  Expense,
  Product,
  Sale,
  SaleItem,
} from '../types/index.ts';

const sampleSaleItems: SaleItem[] = [
  {
    id: 1,
    sale_id: 101,
    product_id: 10,
    product_name: 'أرز بسمتي 5 كجم',
    qty: 2,
    price: 3500,
    cost_price_at_sale: 2900,
  },
];

const sampleCustomer: Customer = {
  id: 7,
  store_id: 1,
  name: 'أحمد سالم',
  phone: '777123456',
  opening_balance: 1000,
  total_debt: 4500,
  credit_balance: 0,
  status: 'active',
  registered_at: '2026-01-01T10:00:00.000Z',
};

const sampleSale: Sale = {
  id: 101,
  store_id: 1,
  customer_id: 7,
  total_amount: 7000,
  paid_amount: 2500,
  remaining_amount: 4500,
  payment_type: 'آجل',
  created_at: '2026-05-01T09:30:00.000Z',
};

const samplePayment: CustomerPayment = {
  id: 22,
  store_id: 1,
  customer_id: 7,
  amount: 2000,
  method: 'نقداً',
  receipt_number: 'PAY-000022',
  notes: 'دفعة جزئية',
  created_at: '2026-05-02T12:00:00.000Z',
};

const sampleExpense: Expense = {
  id: 5,
  store_id: 1,
  category: 'كهرباء',
  amount: 12000,
  payment_method: 'نقداً',
  date: '2026-05-02',
  payee: 'مؤسسة الكهرباء',
  reference: 'EL-99',
  notes: 'فاتورة شهر مايو',
  created_at: '2026-05-02T08:00:00.000Z',
};

const sampleShiftReport: DrawerCloseReportSnapshot = {
  id: 1,
  store_id: 1,
  shift_id: 14,
  operator_name: 'محمد',
  closed_by: 'محمد',
  opening_at: '2026-05-02T07:00:00.000Z',
  closing_at: '2026-05-02T22:00:00.000Z',
  opening_amount: 10000,
  closing_amount: 41500,
  expected_cash: 42000,
  cash_variance: -500,
  total_sales_volume: 45000,
  total_cash_sales: 30000,
  total_credit_sales: 8000,
  total_network_sales: 5000,
  total_bank_sales: 2000,
  cash_payments: 6000,
  total_returns_amount: 1000,
  cash_returns_amount: 1000,
  total_expenses_amount: 3000,
  cash_expenses_amount: 3000,
  sales_count: 25,
  returns_count: 1,
  expenses_count: 2,
  payments_count: 3,
  report_text: 'تقرير وردية',
  is_immutable: true,
};

const sampleProducts: Product[] = [
  {
    id: 1,
    store_id: 1,
    name: 'سكر ناعم',
    barcode: '123456',
    unit_type: 'قطعة',
    cost_price: 200,
    sale_price: 280,
    quantity: 2,
    min_stock: 5,
    expiry_date: '2020-01-01',
    is_active: 1,
  },
  {
    id: 2,
    store_id: 1,
    name: 'زيت طبخ',
    barcode: '654321',
    unit_type: 'قطعة',
    cost_price: 1000,
    sale_price: 1300,
    quantity: 20,
    min_stock: 4,
    expiry_date: '2030-01-01',
    is_active: 1,
  },
];

test('document builders generate offline Arabic receipts and reports for all app document types', () => {
  const saleDoc = buildSaleReceiptDocument({
    storeName: 'بقالة الخير',
    saleId: 101,
    items: sampleSaleItems,
    totalAmount: 7000,
    paidAmount: 2500,
    remainingAmount: 4500,
    discountAmount: 200,
    paymentType: 'آجل',
    customerName: 'أحمد سالم',
    dateStr: '2026-05-01',
    isCopy: true,
    widthMm: 80,
    cutPaper: true,
  });
  assert.equal(saleDoc.kind, 'sale_invoice');
  assert.equal(saleDoc.widthMm, 80);
  assert.equal(saleDoc.cutPaper, true);
  assert.equal(saleDoc.barcodeText, 'INV-101');
  assert.match(saleDoc.text, /نسخة إضافية/);
  assert.match(saleDoc.text, /أرز بسمتي 5 كجم/);
  assert.match(saleDoc.text, /الخصم/);

  const paymentDoc = buildPaymentVoucherDocument({
    storeName: 'بقالة الخير',
    payment: samplePayment,
    customerName: 'أحمد سالم',
    customerPhone: '777123456',
    balanceBefore: 6500,
    balanceAfter: 4500,
    widthMm: 58,
  });
  assert.equal(paymentDoc.kind, 'payment_voucher');
  assert.equal(paymentDoc.barcodeText, 'PAY-22');
  assert.match(paymentDoc.text, /سند قبض/);
  assert.match(paymentDoc.text, /دفعة جزئية/);

  const stmtDoc = buildCustomerStatementDocument({
    storeName: 'بقالة الخير',
    customer: sampleCustomer,
    sales: [sampleSale],
    payments: [samplePayment],
    totalSalesAmount: 7000,
    totalPaidAmount: 2500,
    remainingDebt: 4500,
  });
  assert.equal(stmtDoc.kind, 'customer_statement');
  assert.equal(stmtDoc.barcodeText, 'CUST-7');
  assert.match(stmtDoc.text, /كشف حساب عميل/);
  assert.match(stmtDoc.text, /PAY-22/);

  const expVoucher = buildExpenseVoucherDocument({
    storeName: 'بقالة الخير',
    expense: sampleExpense,
  });
  assert.equal(expVoucher.kind, 'expense_voucher');
  assert.equal(expVoucher.barcodeText, 'EXP-5');
  assert.match(expVoucher.text, /مؤسسة الكهرباء/);

  const expSummary = buildExpensesSummaryReportDocument({
    storeName: 'بقالة الخير',
    expenses: [sampleExpense],
    fromDate: '2026-05-01',
    toDate: '2026-05-31',
  });
  assert.equal(expSummary.kind, 'cash_voucher');
  assert.match(expSummary.text, /تقرير المصروفات/);

  const salesReport = buildSalesReportDocument({
    storeName: 'بقالة الخير',
    fromDate: '2026-05-01',
    toDate: '2026-05-31',
    grossSales: 50000,
    returnsAmount: 2000,
    netSales: 48000,
    netCOGS: 35000,
    grossProfit: 13000,
    expensesAmount: 3000,
    netProfit: 10000,
    invoiceCount: 40,
    bestSellers: [{ name: 'أرز بسمتي', qty: 12, revenue: 42000 }],
  });
  assert.equal(salesReport.kind, 'sales_report');
  assert.match(salesReport.text, /صافي الربح/);
  assert.match(salesReport.text, /أرز بسمتي/);

  const shiftDoc = buildShiftCloseReportDocument({
    storeName: 'بقالة الخير',
    report: sampleShiftReport,
  });
  assert.equal(shiftDoc.kind, 'shift_close_report');
  assert.equal(shiftDoc.barcodeText, 'SHIFT-14');
  assert.match(shiftDoc.text, /Z-Report/);

  const lowStockDoc = buildInventoryReportDocument({
    storeName: 'بقالة الخير',
    products: sampleProducts,
    mode: 'low_stock',
  });
  assert.equal(lowStockDoc.kind, 'inventory_report');
  assert.match(lowStockDoc.text, /سكر ناعم/);
  assert.doesNotMatch(lowStockDoc.text, /زيت طبخ/);

  const expiredDoc = buildInventoryReportDocument({
    storeName: 'بقالة الخير',
    products: sampleProducts,
    mode: 'expired',
  });
  assert.match(expiredDoc.text, /سكر ناعم/);
  assert.doesNotMatch(expiredDoc.text, /زيت طبخ/);

  const customersDoc = buildCustomersSummaryReportDocument({
    storeName: 'بقالة الخير',
    customers: [sampleCustomer],
  });
  assert.equal(customersDoc.kind, 'customers_report');
  assert.match(customersDoc.text, /أحمد سالم/);
});

test('printUnifiedDocument sends directly via native Bluetooth when address is configured and falls back to Android PrintManager when empty', async () => {
  const doc = buildSaleReceiptDocument({
    storeName: 'بقالة الخير',
    saleId: 101,
    items: sampleSaleItems,
    totalAmount: 7000,
    paidAmount: 7000,
    remainingAmount: 0,
    paymentType: 'نقداً',
    dateStr: '2026-05-01',
    widthMm: 80,
    cutPaper: true,
  });

  const captured: {
    printArgs?: { address?: string; widthMm?: number; cutPaper?: boolean; barcodeText?: string };
    systemArgs?: { text?: string; html?: string; jobName?: string; widthMm?: number };
  } = {};

  const plugin = {
    openBluetoothSettings: async () => undefined,
    listPairedDevices: async () => ({ devices: [] }),
    connect: async ({ address }: { address: string }) => ({ name: 'XP-80', address }),
    print: async (opts: { address?: string; widthMm?: number; cutPaper?: boolean; barcodeText?: string }) => {
      captured.printArgs = opts;
      return { printed: true };
    },
    systemPrint: async (opts: { text?: string; html?: string; jobName?: string; widthMm?: number }) => {
      captured.systemArgs = opts;
      return { started: true };
    },
  };

  const btRes = await printUnifiedDocument(doc, {
    isNative: true,
    printerAddress: '00:11:22:33:44:55',
    plugin,
  });
  assert.equal(btRes.ok, true);
  assert.equal(btRes.mode, 'bluetooth');
  assert.equal(captured.printArgs?.address, '00:11:22:33:44:55');
  assert.equal(captured.printArgs?.widthMm, 80);
  assert.equal(captured.printArgs?.cutPaper, true);
  assert.equal(captured.printArgs?.barcodeText, 'INV-101');

  const sysRes = await printUnifiedDocument(doc, {
    isNative: true,
    printerAddress: '',
    plugin,
  });
  assert.equal(sysRes.ok, true);
  assert.equal(sysRes.mode, 'native_print');
  assert.equal(captured.systemArgs?.widthMm, 80);

  await assert.rejects(
    () =>
      printUnifiedDocument(doc, {
        isNative: true,
        printerAddress: '00:11:22:33:44:55',
        plugin: {
          ...plugin,
          print: async () => {
            throw new Error('Printer is out of paper');
          },
        },
      }),
    /نفد ورق الطابعة/,
  );
});
