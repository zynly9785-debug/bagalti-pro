import test from 'node:test';
import assert from 'node:assert/strict';

const data = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => data.set(key, value),
  removeItem: (key: string) => data.delete(key),
};

const { db } = await import('./sqlite-simulation.ts');

const baseState = () => ({
  users: [],
  products: [
    {
      id: 1,
      store_id: 1,
      name: 'أرز',
      barcode: '111',
      unit_type: 'كيلو',
      category: 'مواد',
      cost_price: 80,
      sale_price: 100,
      quantity: 20,
      min_stock: 2,
      is_active: 1,
    },
  ],
  customers: [],
  sales: [],
  sale_items: [],
  returns: [],
  subscription_packages: [],
  parked_sales: [],
});

test('creditReturn يقرب القيم العشرية بدقة ويخصم الدين دون تعديل المخزون', () => {
  db.restoreFromRawState(baseState() as any);
  const customer = db.insertCustomer(1, 'عميل عشري', '770111222', 100);
  const ret = db.creditReturn({
    store_id: 1,
    customer_id: customer.id,
    product_id: 1,
    amount: 33.334,
  });
  assert.equal(ret.amount, 33.33);
  assert.equal(ret.debt_credit_amount, 33.33);
  assert.equal(ret.cash_refund_amount, 0);
  assert.equal(db.getCustomerById(1, customer.id)?.total_debt, 66.67);
  assert.equal(db.getProducts(1)[0].quantity, 20);
  const ledger = db.getCustomerLedger(1, customer.id);
  const returnEntry = ledger.find((e) => e.reference === `RET-${ret.id}`);
  assert.equal(returnEntry?.credit, 33.33);
});

test('creditReturn يرفض الصفر والسالب والمنتج غير الموجود والمبلغ الأكبر من الدين', () => {
  db.restoreFromRawState(baseState() as any);
  const customer = db.insertCustomer(1, 'عميل تحقق', '770111333', 50);
  assert.throws(() => db.creditReturn({ store_id: 1, customer_id: customer.id, product_id: 1, amount: 0 }), /موجباً/);
  assert.throws(() => db.creditReturn({ store_id: 1, customer_id: customer.id, product_id: 1, amount: -5 }), /موجباً/);
  assert.throws(() => db.creditReturn({ store_id: 1, customer_id: customer.id, product_id: 999, amount: 10 }), /لا يتبع/);
  assert.throws(() => db.creditReturn({ store_id: 1, customer_id: customer.id, product_id: 1, amount: 50.02 }), /أكبر من دين العميل/);
  assert.equal(db.getCustomerById(1, customer.id)?.total_debt, 50);
});

test('returnFromInvoice يعزل المرتجعات السابقة حسب store_id ولا يتأثر بسجل متجر آخر', () => {
  const state = baseState() as any;
  state.returns = [
    {
      id: 99,
      store_id: 2,
      sale_id: 1,
      customer_id: null,
      product_id: 1,
      qty: 2,
      amount: 200,
      cash_refund_amount: 200,
      debt_credit_amount: 0,
      type: 'invoice',
      created_at: '2026-12-01 10:00:00',
    },
  ];
  db.restoreFromRawState(state);
  const { sale } = db.completeSale({
    store_id: 1,
    customer_id: null,
    total_amount: 200,
    paid_amount: 200,
    remaining_amount: 0,
    payment_type: 'نقداً',
    items: [{ product_id: 1, product_name: 'أرز', qty: 2, price: 100 }],
  });
  const ret = db.returnFromInvoice({
    store_id: 1,
    sale_id: sale.id,
    customer_id: null,
    product_id: 1,
    qty: 2,
  });
  assert.equal(ret.amount, 200);
  assert.equal(db.getProducts(1)[0].quantity, 20);
});

test('returnFromInvoice يوزع المرتجع بالترتيب: خصم دين ثم إعادة رصيد دائن ثم رد نقدي', () => {
  db.restoreFromRawState(baseState() as any);
  const customer = db.insertCustomer(1, 'عميل برصيد دائن', '770111444', 0);
  // Pre-fund customer credit balance = 100
  db.payCustomerDebt(1, customer.id, 100, { method: 'نقداً' });
  assert.equal(db.getCustomerCreditBalance(1, customer.id), 100);

  // Sale total = 300: paid cash = 100, credit used = 100, remaining debt = 100
  const { sale } = db.completeSale({
    store_id: 1,
    customer_id: customer.id,
    total_amount: 300,
    paid_amount: 100,
    remaining_amount: 200,
    payment_type: 'آجل',
    items: [{ product_id: 1, product_name: 'أرز', qty: 3, price: 100 }],
  });
  assert.equal(sale.credit_balance_used, 100);
  assert.equal(sale.remaining_amount, 100);
  assert.equal(db.getCustomerById(1, customer.id)?.total_debt, 100);

  // Return all 3 units (300): 100 debt credit, 100 credit restored, 100 cash refund
  const ret = db.returnFromInvoice({
    store_id: 1,
    sale_id: sale.id,
    customer_id: customer.id,
    product_id: 1,
    qty: 3,
  });
  assert.equal(ret.amount, 300);
  assert.equal(ret.debt_credit_amount, 100);
  assert.equal(ret.credit_balance_restored, 100);
  assert.equal(ret.cash_refund_amount, 100);
  assert.equal(db.getCustomerById(1, customer.id)?.total_debt, 0);
  assert.equal(db.getCustomerCreditBalance(1, customer.id), 100);
});

test('الفاتورة الحرة ليس لها أصناف مسجلة وترفض returnFromInvoice بأمان', () => {
  db.restoreFromRawState(baseState() as any);
  const customer = db.insertCustomer(1, 'عميل فاتورة حرة', '770111555', 0);
  const freeSale = db.insertFreeCustomerInvoice(1, customer.id, {
    description: 'توصيل خاص',
    totalAmount: 120,
    paidAmount: 0,
    paymentType: 'آجل',
    date: '2026-12-01',
  });
  assert.equal(db.getSaleItems(freeSale.id).length, 0);
  assert.throws(
    () =>
      db.returnFromInvoice({
        store_id: 1,
        sale_id: freeSale.id,
        customer_id: customer.id,
        product_id: 1,
        qty: 1,
      }),
    /غير موجود في الفاتورة/,
  );
});
