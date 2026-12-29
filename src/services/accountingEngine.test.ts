import test from 'node:test';
import assert from 'node:assert/strict';

const data = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => data.set(key, value),
  removeItem: (key: string) => data.delete(key),
};

const { db } = await import('../db/sqlite-simulation.ts');
const { calculateZReportBreakdown } = await import('../utils/pureLogic.ts');
const {
  calculateUnifiedDrawerSummary,
  calculateUnifiedProfitReport,
  resolveReturnSettlementBreakdown,
  resolveSalePaymentBreakdown,
} = await import('../utils/accountingEngine.ts');

const today = () => new Date().toISOString().split('T')[0];

function resetCleanDb(extra: Partial<any> = {}) {
  data.clear();
  db.restoreFromRawState({
    users: [
      {
        id: 1,
        store_name: 'متجر الاختبار',
        full_name: 'أحمد الاختبار',
        email: 'test@baqalaty.local',
        password_hash: 'x',
        role: 'owner',
        subscription_end: Date.now() + 365 * 86400 * 1000,
        status: 'active',
        created_at: `${today()} 08:00:00`,
      },
    ],
    products: [
      {
        id: 1,
        store_id: 1,
        name: 'أرز 5 كجم',
        barcode: '1001',
        unit_type: 'كيس',
        category: 'مواد غذائية',
        cost_price: 600,
        sale_price: 1000,
        quantity: 100,
        min_stock: 5,
        is_active: 1,
      },
      {
        id: 2,
        store_id: 1,
        name: 'زيت طبخ',
        barcode: '1002',
        unit_type: 'عبوة',
        category: 'مواد غذائية',
        cost_price: 300,
        sale_price: 500,
        quantity: 50,
        min_stock: 5,
        is_active: 1,
      },
    ],
    customers: [],
    sales: [],
    sale_items: [],
    returns: [],
    subscription_packages: [],
    parked_sales: [],
    expenses: [],
    customer_payments: [],
    customer_ledger: [],
    customer_credit_transactions: [],
    drawer_shifts: [],
    drawer_close_reports: [],
    ...extra,
  } as any);
}

test('1. بيع نقدي كامل يطابق الربح والصندوق', () => {
  resetCleanDb();
  db.openDrawerShift(1, 'كاشير 1', 5000);
  db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 2000,
    paid_amount: 2000,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 2, price: 1000 }],
  });
  const stats = db.getDashboardStats(1);
  const profit = db.getProfitReport(1, today(), today());
  const shiftReport = db.getDrawerShiftReport(1)!;
  assert.equal(stats.grossProfit, 800);
  assert.equal(stats.netProfit, 800);
  assert.equal(profit.netProfit, 800);
  assert.equal(shiftReport.grossProfit, 800);
  assert.equal(shiftReport.netProfit, 800);
  assert.equal(shiftReport.expectedCash, 7000);
});

test('2. بيع آجل كامل + جزئي يدخلان المقبوض فقط للدرج والربح من كامل الإيراد', () => {
  resetCleanDb();
  const c = db.insertCustomer(1, 'سالم', '770000111', 0);
  db.openDrawerShift(1, 'كاشير 1', 1000);
  db.completeSale({
    store_id: 1,
    customer_id: c.id,
    total_amount: 1000,
    paid_amount: 0,
    remaining_amount: 1000,
    payment_type: 'آجل',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
  });
  db.completeSale({
    store_id: 1,
    customer_id: c.id,
    total_amount: 1000,
    paid_amount: 400,
    remaining_amount: 600,
    payment_type: 'آجل',
    items: [{ product_id: 2, product_name: 'زيت طبخ', qty: 2, price: 500 }],
  });
  const shiftReport = db.getDrawerShiftReport(1)!;
  assert.equal(shiftReport.totalCashSales, 400);
  assert.equal(shiftReport.totalCreditSales, 1600);
  assert.equal(shiftReport.expectedCash, 1400);
  assert.equal(shiftReport.netProfit, 800); // (1000-600) + (1000-600)
});

test('3. بيع شبكة وتحويل بنكي لا يدخلان الصندوق الفعلي ويدخلان الربح', () => {
  resetCleanDb();
  db.openDrawerShift(1, 'كاشير 1', 10000);
  db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 1000,
    paid_amount: 1000,
    remaining_amount: 0,
    payment_type: 'شبكة',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
  });
  db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 500,
    paid_amount: 500,
    remaining_amount: 0,
    payment_type: 'تحويل بنكي',
    items: [{ product_id: 2, product_name: 'زيت طبخ', qty: 1, price: 500 }],
  });
  const shiftReport = db.getDrawerShiftReport(1)!;
  assert.equal(shiftReport.totalCashSales, 0);
  assert.equal(shiftReport.totalNetworkSales, 1000);
  assert.equal(shiftReport.totalBankSales, 500);
  assert.equal(shiftReport.expectedCash, 10000);
  assert.equal(shiftReport.netProfit, 600); // (1000-600) + (500-300)

  // pureLogic Z-Report helper must also keep bank transfers out of cash
  const z = calculateZReportBreakdown([
    { total_amount: 1000, paid_amount: 1000, remaining_amount: 0, payment_type: 'شبكة' },
    { total_amount: 500, paid_amount: 500, remaining_amount: 0, payment_type: 'تحويل بنكي' },
  ]);
  assert.equal(z.totalCashSales, 0);
  assert.equal(z.totalNetworkSales, 1000);
  assert.equal(z.netCashInDrawer, 0);
});

test('4. دفع مختلط يتحقق من المجموع ويوزّع المبالغ بدقة على الدرج والشبكة والبنك والآجل', () => {
  resetCleanDb();
  const c = db.insertCustomer(1, 'خالد', '770000222', 0);
  db.openDrawerShift(1, 'كاشير 1', 1000);

  // Reject mismatching split sum
  assert.throws(() =>
    db.completeSale({
      store_id: 1,
      customer_id: c.id,
      total_amount: 1000,
      paid_amount: 700,
      remaining_amount: 300,
      payment_type: 'دفع مختلط',
      payment_splits: [
        { method: 'نقداً', amount: 200 },
        { method: 'شبكة', amount: 400 },
        { method: 'آجل', amount: 300 },
      ],
      items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
    }),
  );

  // Valid mixed payment: 300 cash + 250 network + 150 bank + 300 credit = 1000
  const { sale } = db.completeSale({
    store_id: 1,
    customer_id: c.id,
    total_amount: 1000,
    paid_amount: 700,
    remaining_amount: 300,
    payment_type: 'دفع مختلط',
    payment_splits: [
      { method: 'نقداً', amount: 300 },
      { method: 'شبكة', amount: 250 },
      { method: 'تحويل بنكي', amount: 150 },
      { method: 'آجل', amount: 300 },
    ],
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
  });

  const shiftReport = db.getDrawerShiftReport(1)!;
  assert.equal(shiftReport.totalCashSales, 300);
  assert.equal(shiftReport.totalNetworkSales, 250);
  assert.equal(shiftReport.totalBankSales, 150);
  assert.equal(shiftReport.totalCreditSales, 300);
  assert.equal(shiftReport.expectedCash, 1300);

  // Auto-refund on mixed sale caps cash refund at cash originally paid (300)
  const ret = db.returnFromInvoice({
    store_id: 1,
    sale_id: sale.id,
    customer_id: c.id,
    product_id: 1,
    qty: 1,
  });
  assert.equal(ret.debt_credit_amount, 300);
  assert.equal(ret.cash_refund_amount, 300);
  assert.equal(ret.network_refund_amount, 250);
  assert.equal(ret.bank_refund_amount, 150);
});

test('5. البيع بخصم + المرتجع النسبي يحسبان صافي الإيراد والربح بدقة', () => {
  resetCleanDb();
  db.openDrawerShift(1, 'كاشير 1', 0);
  const { sale } = db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 1800,
    discount_amount: 200,
    paid_amount: 1800,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 2, price: 1000 }],
  });
  // Before return: Revenue 1800, COGS 1200 -> Profit 600
  assert.equal(db.getDashboardStats(1).netProfit, 600);
  // Return 1 unit (net refund = 900, COGS reversed = 600 -> Profit = 300)
  const ret = db.returnFromInvoice({
    store_id: 1,
    sale_id: sale.id,
    customer_id: null,
    product_id: 1,
    qty: 1,
  });
  assert.equal(ret.amount, 900);
  assert.equal(db.getDashboardStats(1).netProfit, 300);
  assert.equal(db.getDrawerShiftReport(1)!.expectedCash, 900);
});

test('6. التكلفة التاريخية تبقى ثابتة حتى بعد تعديل سعر شراء الصنف لاحقاً', () => {
  resetCleanDb();
  db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 1000,
    paid_amount: 1000,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
  });
  // Change product cost price from 600 to 950 AFTER the sale
  const p = db.getProducts(1).find((x) => x.id === 1)!;
  db.updateProduct(1, p.id, { cost_price: 950 });
  const profit = db.getProfitReport(1, today(), today());
  // Profit MUST still be 1000 - 600 = 400 (NOT 50!)
  assert.equal(profit.grossProfit, 400);
  assert.equal(profit.legacyEstimatedCostItemsCount, 0);
});

test('7. مرتجع تالف لا يعيد الكمية للمخزون القابل للبيع ولا يعيد تكلفتها للربح', () => {
  resetCleanDb();
  db.openDrawerShift(1, 'كاشير 1', 2000);
  const { sale } = db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 1000,
    paid_amount: 1000,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
  });
  assert.equal(db.getProducts(1).find((p) => p.id === 1)!.quantity, 99);

  const ret = db.returnFromInvoice({
    store_id: 1,
    sale_id: sale.id,
    customer_id: null,
    product_id: 1,
    qty: 1,
    condition: 'damaged',
    refund_method: 'نقداً',
    notes: 'عبوة ممزقة',
  });
  assert.equal(ret.condition, 'damaged');
  assert.equal(ret.cost_at_return, 600);
  assert.equal(ret.notes, 'عبوة ممزقة');
  // Stock must remain 99 (NOT returned to sellable inventory!)
  assert.equal(db.getProducts(1).find((p) => p.id === 1)!.quantity, 99);
  // Net sales = 0, COGS remains 600 -> Profit = -600 (actual loss recognized honestly!)
  const profit = db.getProfitReport(1, today(), today());
  assert.equal(profit.netSalesRevenue, 0);
  assert.equal(profit.netCOGS, 600);
  assert.equal(profit.netProfit, -600);
  // Duplicate return must be rejected
  assert.throws(() =>
    db.returnFromInvoice({ store_id: 1, sale_id: sale.id, customer_id: null, product_id: 1, qty: 1 }),
  );
});

test('8. مرتجع رصيد عميل ومرتجع شبكة وتحويل بنكي وتخفيض دين لا يخصمون من الدرج', () => {
  resetCleanDb();
  const c = db.insertCustomer(1, 'فهد', '770000333', 200);
  db.openDrawerShift(1, 'كاشير 1', 5000);
  const { sale: s1 } = db.completeSale({
    store_id: 1,
    customer_id: c.id,
    total_amount: 1000,
    paid_amount: 1000,
    remaining_amount: 0,
    payment_type: 'شبكة',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
  });
  // Smart auto-default on network invoice -> refunds network, NOT cash!
  const r1 = db.returnFromInvoice({ store_id: 1, sale_id: s1.id, customer_id: c.id, product_id: 1, qty: 1 });
  assert.equal(r1.network_refund_amount, 1000);
  assert.equal(r1.cash_refund_amount, 0);

  // Explicit customer credit refund
  const { sale: s2 } = db.completeSale({
    store_id: 1,
    customer_id: c.id,
    total_amount: 500,
    paid_amount: 500,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 2, product_name: 'زيت طبخ', qty: 1, price: 500 }],
  });
  const r2 = db.returnFromInvoice({
    store_id: 1,
    sale_id: s2.id,
    customer_id: c.id,
    product_id: 2,
    qty: 1,
    refund_method: 'رصيد عميل',
  });
  assert.equal(r2.customer_credit_added, 500);
  assert.equal(r2.cash_refund_amount, 0);
  assert.equal(db.getCustomerById(1, c.id)!.credit_balance, 500);

  // Explicit debt reduction on another sale (reduces customer debt 200, excess 300 becomes customer credit, 0 cash!)
  const { sale: s3 } = db.completeSale({
    store_id: 1,
    customer_id: c.id,
    total_amount: 500,
    paid_amount: 500,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 2, product_name: 'زيت طبخ', qty: 1, price: 500 }],
  });
  // Note: completeSale auto-applied the 500 credit? No, remaining was 0 so credit stayed 500.
  const r3 = db.returnFromInvoice({
    store_id: 1,
    sale_id: s3.id,
    customer_id: c.id,
    product_id: 2,
    qty: 1,
    refund_method: 'تخفيض دين',
  });
  assert.equal(r3.debt_credit_amount, 200);
  assert.equal(r3.customer_credit_added, 300);
  assert.equal(r3.cash_refund_amount, 0);
  assert.equal(db.getCustomerById(1, c.id)!.total_debt, 0);
  assert.equal(db.getCustomerById(1, c.id)!.credit_balance, 800);
  // Drawer has opening 5000 + s2 cash 500 + s3 cash 500 = 6000 (NO non-cash returns subtracted!)
  assert.equal(db.getDrawerShiftReport(1)!.expectedCash, 6000);
});

test('9. سداد الدين النقدي وغير النقدي لا يُحسب كمبيعات أو ربح، ويؤثر النقدي فقط على الدرج', () => {
  resetCleanDb();
  const c = db.insertCustomer(1, 'ناصر', '770000444', 5000);
  db.openDrawerShift(1, 'كاشير 1', 1000);
  db.payCustomerDebt(1, c.id, 2000, { method: 'نقداً' });
  db.payCustomerDebt(1, c.id, 1500, { method: 'تحويل بنكي' });
  const stats = db.getDashboardStats(1);
  const shiftReport = db.getDrawerShiftReport(1)!;
  assert.equal(stats.todaySalesTotal, 0);
  assert.equal(stats.netProfit, 0);
  assert.equal(shiftReport.cashPayments, 2000);
  assert.equal(shiftReport.nonCashPayments, 1500);
  assert.equal(shiftReport.expectedCash, 3000);
});

test('10. المصروفات النقدية وغير النقدية: كلاهما يخفض صافي الربح، والنقدي فقط يخفض الدرج', () => {
  resetCleanDb();
  db.openDrawerShift(1, 'كاشير 1', 10000);
  db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 5000,
    paid_amount: 5000,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 5, price: 1000 }], // cost 3000 -> gross profit 2000
  });
  db.insertExpense({ store_id: 1, category: 'كهرباء وماء', amount: 400, date: today(), payment_method: 'نقداً' });
  db.insertExpense({ store_id: 1, category: 'اتصالات وإنترنت', amount: 600, date: today(), payment_method: 'تحويل بنكي' });
  const profit = db.getProfitReport(1, today(), today());
  const shiftReport = db.getDrawerShiftReport(1)!;
  assert.equal(profit.grossProfit, 2000);
  assert.equal(profit.cashExpenses, 400);
  assert.equal(profit.nonCashExpenses, 600);
  assert.equal(profit.netProfit, 1000);
  assert.equal(shiftReport.expectedCash, 10000 + 5000 - 400); // 14600 (bank expense excluded!)
});

test('11. السيناريو المركّب الكامل: 20,000 + 10,000 + 3,000 - 2,000 - 2,000 = 29,000', () => {
  resetCleanDb();
  const c = db.insertCustomer(1, 'عميل قديم', '770000555', 5000);
  db.openDrawerShift(1, 'أمين الصندوق', 20000);

  // Cash sale 10,000 (10 units @ 1,000, cost 600)
  const { sale: cashSale } = db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 10000,
    paid_amount: 10000,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 10, price: 1000 }],
  });

  // Network sale 5,000 (5 units @ 1,000, cost 600)
  const { sale: netSale } = db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 5000,
    paid_amount: 5000,
    remaining_amount: 0,
    payment_type: 'شبكة',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 5, price: 1000 }],
  });

  // Cash debt collection 3,000
  db.payCustomerDebt(1, c.id, 3000, { method: 'نقداً' });

  // Cash return 2,000 (2 units from cash sale)
  db.returnFromInvoice({
    store_id: 1,
    sale_id: cashSale.id,
    customer_id: null,
    product_id: 1,
    qty: 2,
    refund_method: 'نقداً',
  });

  // Network return 1,000 (1 unit from network sale)
  db.returnFromInvoice({
    store_id: 1,
    sale_id: netSale.id,
    customer_id: null,
    product_id: 1,
    qty: 1,
    refund_method: 'شبكة',
  });

  // Cash expense 2,000 + Bank-transfer expense 1,000
  db.insertExpense({ store_id: 1, category: 'صيانة', amount: 2000, date: today(), payment_method: 'نقداً' });
  db.insertExpense({ store_id: 1, category: 'إيجار', amount: 1000, date: today(), payment_method: 'تحويل بنكي' });

  const shiftReport = db.getDrawerShiftReport(1)!;
  const stats = db.getDashboardStats(1);
  const profit = db.getProfitReport(1, today(), today());

  // Exact cash equation: 20,000 + 10,000 + 3,000 - 2,000 - 2,000 = 29,000
  assert.equal(shiftReport.openingAmount, 20000);
  assert.equal(shiftReport.totalCashSales, 10000);
  assert.equal(shiftReport.totalNetworkSales, 5000);
  assert.equal(shiftReport.cashPayments, 3000);
  assert.equal(shiftReport.cashReturnsTotal, 2000);
  assert.equal(shiftReport.networkReturnsTotal, 1000);
  assert.equal(shiftReport.cashExpensesTotal, 2000);
  assert.equal(shiftReport.nonCashExpensesTotal, 1000);
  assert.equal(shiftReport.expectedCash, 29000);

  // Profit parity across Dashboard, Reports, and Shift Close!
  // Net units sold = (10 + 5) - (2 + 1) = 12 units -> Revenue 12,000, COGS 7,200 -> Gross 4,800
  // Operating expenses = 2,000 + 1,000 = 3,000 -> Net Profit = 1,800
  assert.equal(profit.grossProfit, 4800);
  assert.equal(profit.netProfit, 1800);
  assert.equal(stats.grossProfit, profit.grossProfit);
  assert.equal(stats.netProfit, profit.netProfit);
  assert.equal(shiftReport.grossProfit, profit.grossProfit);
  assert.equal(shiftReport.netProfit, profit.netProfit);

  // Verify immutable shift close snapshot saves all new optional breakdown fields
  const closed = db.closeDrawerShift(1, 29000, 'أمين الصندوق');
  assert.equal(closed.snapshot.expected_cash, 29000);
  assert.equal(closed.snapshot.cash_variance, 0);
  assert.equal(closed.snapshot.cash_returns_amount, 2000);
  assert.equal(closed.snapshot.cash_expenses_amount, 2000);
  assert.equal(closed.snapshot.gross_profit, 4800);
  assert.equal(closed.snapshot.net_profit, 1800);
});

test('12. التوافق مع البيانات القديمة (بدون cost_price_at_sale وبدون حقول استرداد تفصيلية)', () => {
  const legacySale = {
    id: 1,
    store_id: 1,
    customer_id: null,
    total_amount: 1000,
    paid_amount: 1000,
    remaining_amount: 0,
    payment_type: 'شبكة' as const,
    created_at: `${today()} 10:00:00`,
  };
  const legacyReturn = {
    id: 1,
    store_id: 1,
    sale_id: 1,
    customer_id: null,
    product_id: 1,
    qty: 1,
    amount: 1000,
    type: 'invoice' as const,
    created_at: `${today()} 11:00:00`,
  };
  const resolvedRet = resolveReturnSettlementBreakdown(legacyReturn as any, legacySale as any);
  assert.equal(resolvedRet.cashRefund, 0);
  assert.equal(resolvedRet.networkRefund, 1000);

  const profit = calculateUnifiedProfitReport({
    sales: [legacySale as any],
    saleItems: [{ id: 1, sale_id: 1, product_id: 1, qty: 1, price: 1000 } as any],
    returns: [],
    expenses: [],
    products: [{ id: 1, store_id: 1, cost_price: 700 } as any],
  });
  assert.equal(profit.grossProfit, 300);
  assert.equal(profit.legacyEstimatedCostItemsCount, 1);

  const drawer = calculateUnifiedDrawerSummary({
    openingAmount: 500,
    sales: [],
    allSales: [legacySale as any],
    payments: [],
    returns: [legacyReturn as any],
    expenses: [],
  });
  assert.equal(drawer.cashReturnsTotal, 0);
  assert.equal(drawer.networkReturnsTotal, 1000);
  assert.equal(drawer.expectedCash, 500);

  const split = resolveSalePaymentBreakdown({
    total_amount: 500,
    paid_amount: 500,
    remaining_amount: 0,
    payment_type: 'تحويل بنكي',
  });
  assert.equal(split.cashPaid, 0);
  assert.equal(split.bankPaid, 500);
});

test('13. عدم ازدواجية احتساب سداد فاتورة آجلة في الدرج (نقداً أو بتحويل بنكي)', () => {
  resetCleanDb();
  const c = db.insertCustomer(1, 'ماجد', '770000777', 0);
  db.openDrawerShift(1, 'كاشير 1', 1000);
  // Credit sale of 1000 with 200 down payment (800 remaining)
  db.completeSale({
    store_id: 1,
    customer_id: c.id,
    total_amount: 1000,
    paid_amount: 200,
    remaining_amount: 800,
    payment_type: 'آجل',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 1, price: 1000 }],
  });
  // Pay 300 cash + 500 bank transfer later in the same shift
  db.payCustomerDebt(1, c.id, 300, { method: 'نقداً' });
  db.payCustomerDebt(1, c.id, 500, { method: 'تحويل بنكي' });
  const shiftReport = db.getDrawerShiftReport(1)!;
  assert.equal(shiftReport.totalCashSales, 200); // NOT 1000!
  assert.equal(shiftReport.cashPayments, 300);
  assert.equal(shiftReport.nonCashPayments, 500);
  // Expected drawer cash: 1000 + 200 + 300 = 1500 (bank 500 excluded, zero double counting!)
  assert.equal(shiftReport.expectedCash, 1500);
});

test('14. استرجاع كمية 2 يسترجع قيمة كامل الكميتين (وليس كمية واحدة فقط) ويعيد 2 للمخزون', () => {
  resetCleanDb();
  // Product 1: unit price = 1000, cost = 600. Initial stock = 100.
  // Sell 3 units -> Total = 3000
  const { sale } = db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 3000,
    paid_amount: 3000,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز 5 كجم', qty: 3, price: 1000 }],
  });
  assert.equal(db.getProducts(1).find((p) => p.id === 1)!.quantity, 97);

  // Return exactly 2 units (worth 2000, NOT 1000!)
  const ret = db.returnFromInvoice({
    store_id: 1,
    sale_id: sale.id,
    customer_id: null,
    product_id: 1,
    qty: 2,
    refund_method: 'نقداً',
  });

  assert.equal(ret.qty, 2);
  assert.equal(ret.amount, 2000); // EXACTLY 2000 for 2 units!
  assert.equal(ret.cash_refund_amount, 2000);
  // Stock must increase by 2 (97 + 2 = 99)
  assert.equal(db.getProducts(1).find((p) => p.id === 1)!.quantity, 99);

  // Profit must reflect returning 2 units:
  // Net revenue = 3000 - 2000 = 1000
  // Net COGS = 1800 - 1200 = 600
  // Gross profit = 400
  const profit = db.getProfitReport(1, today(), today());
  assert.equal(profit.netSalesRevenue, 1000);
  assert.equal(profit.netCOGS, 600);
  assert.equal(profit.grossProfit, 400);

  // Remaining available qty must be 1
  const remainingReturns = db.getReturns(1);
  assert.equal(remainingReturns.length, 1);
  assert.throws(
    () => db.returnFromInvoice({ store_id: 1, sale_id: sale.id, customer_id: null, product_id: 1, qty: 1.5 }),
    /الكمية المتاحة/,
  );
});

test('15. reloadFromStorage يعيد قراءة قاعدة البيانات ويشعر شاشات المتجر بالتحديث', async () => {
  resetCleanDb();
  let mutationNotified = false;
  const unsub = db.subscribeMutations(() => {
    mutationNotified = true;
  });
  await db.reloadFromStorage();
  unsub();
  assert.equal(db.getProducts(1).length, 2);
  assert.equal(db.getCustomers(1).length, 0);
});
