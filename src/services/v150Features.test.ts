import test from 'node:test';
import assert from 'node:assert/strict';
import { SQLiteDatabaseHelper } from '../db/sqlite-simulation.ts';
import {
  createIntegrityBackupEnvelope,
  verifyBackupIntegrity,
  CURRENT_BACKUP_SCHEMA_VERSION,
  normalizeLegacyCreditBalanceState,
} from './backupIntegrity.ts';
import { mergeDriveSnapshotsSafely } from './googleDriveMergeEngine.ts';
import {
  APP_VERSION,
  OFFICIAL_APK_DOWNLOAD_URL,
  buildAppShareMessage,
} from '../utils/appRules.ts';
import { filterAndSortCustomers } from '../utils/customerLogic.ts';
import {
  buildNotificationDedupKey,
  shouldShowNotificationOnce,
  resetSeenNotificationsForTests,
} from './pushNotificationsService.ts';

function freshDb() {
  const helper = new SQLiteDatabaseHelper();
  helper.restoreFromRawState({
    users: [],
    products: [],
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
    customer_payment_plans: [],
    customer_communications: [],
    customer_merge_records: [],
    drawer_shifts: [],
    quick_products: [],
    share_outbox: [],
    store_notifications: [],
    drawer_close_reports: [],
    sync_tombstones: [],
  });
  return helper;
}

function setupStoreAndCustomer(helper: SQLiteDatabaseHelper, initialDebt: number, name = 'عميل اختبار') {
  helper.registerUser({
    store_name: 'متجر اختبار',
    owner_name: 'محمد أحمد علي السقاف',
    phone: `77${Math.floor(1000000 + Math.random() * 8999999)}`,
    password: 'password123',
    pin_code: '0000',
    governorate: 'صنعاء',
    district: 'التحرير',
    neighborhood: 'المركز',
  });
  const storeId = helper.getRawState().users[0].id;
  const customer = helper.insertCustomer(storeId, name, `77${Math.floor(1000000 + Math.random() * 8999999)}`, initialDebt);
  return { storeId, customer };
}

test('v1.5.0 Credit Balance Case 1: debt 8000, payment 10000 -> debt 0, credit 2000', () => {
  const helper = freshDb();
  const { storeId, customer } = setupStoreAndCustomer(helper, 8000);
  const payment = helper.payCustomerDebt(storeId, customer.id, 10000, {
    idempotencyKey: 'CASE1-PAY-1',
    method: 'نقداً',
  });
  const after = helper.getCustomerById(storeId, customer.id)!;
  assert.equal(after.total_debt, 0);
  assert.equal(after.credit_balance, 2000);
  assert.equal(payment.debt_applied_amount, 8000);
  assert.equal(payment.credit_added_amount, 2000);
  const txs = helper.getCustomerCreditTransactions(storeId, customer.id);
  assert.equal(txs.length, 1);
  assert.equal(txs[0].kind, 'overpayment_credit');
  assert.equal(txs[0].amount, 2000);
  assert.equal(txs[0].balance_before, 0);
  assert.equal(txs[0].balance_after, 2000);

  // Idempotency replay MUST NOT double-add credit
  helper.payCustomerDebt(storeId, customer.id, 10000, {
    idempotencyKey: 'CASE1-PAY-1',
    method: 'نقداً',
  });
  const afterReplay = helper.getCustomerById(storeId, customer.id)!;
  assert.equal(afterReplay.credit_balance, 2000);
  assert.equal(helper.getCustomerCreditTransactions(storeId, customer.id).length, 1);
});

test('v1.5.0 Credit Balance Cases 2, 3, 4, 5: auto-apply credit on credit invoices', () => {
  const helper = freshDb();
  const { storeId, customer: c2 } = setupStoreAndCustomer(helper, 0, 'عميل 2');
  helper.payCustomerDebt(storeId, c2.id, 2000, { idempotencyKey: 'C2-ADV' });
  const r2 = helper.insertManualCreditInvoice(storeId, {
    customerId: c2.id,
    items: [{ product_name: 'سكر', qty: 1, price: 1500 }],
    idempotencyKey: 'C2-INV',
  });
  assert.equal(r2.sale.credit_balance_before, 2000);
  assert.equal(r2.sale.credit_balance_used, 1500);
  assert.equal(r2.sale.credit_balance_after, 500);
  assert.equal(r2.sale.remaining_amount, 0);
  assert.equal(helper.getCustomerById(storeId, c2.id)!.total_debt, 0);
  assert.equal(helper.getCustomerById(storeId, c2.id)!.credit_balance, 500);

  // Case 3: credit 2000, invoice 2500 -> debt 500, credit 0
  const c3 = helper.insertCustomer(storeId, 'عميل 3', '770000003', 0);
  helper.payCustomerDebt(storeId, c3.id, 2000, { idempotencyKey: 'C3-ADV' });
  const r3 = helper.insertManualCreditInvoice(storeId, {
    customerId: c3.id,
    items: [{ product_name: 'دقيق', qty: 1, price: 2500 }],
    idempotencyKey: 'C3-INV',
  });
  assert.equal(r3.sale.credit_balance_used, 2000);
  assert.equal(r3.sale.remaining_amount, 500);
  assert.equal(helper.getCustomerById(storeId, c3.id)!.total_debt, 500);
  assert.equal(helper.getCustomerById(storeId, c3.id)!.credit_balance, 0);

  // Case 4: credit 0, invoice 2500 -> debt 2500
  const c4 = helper.insertCustomer(storeId, 'عميل 4', '770000004', 0);
  const r4 = helper.insertManualCreditInvoice(storeId, {
    customerId: c4.id,
    items: [{ product_name: 'زيت', qty: 1, price: 2500 }],
    idempotencyKey: 'C4-INV',
  });
  assert.equal(r4.sale.remaining_amount, 2500);
  assert.equal(helper.getCustomerById(storeId, c4.id)!.total_debt, 2500);

  // Case 5: credit 2000, invoice 3000, pay 500 -> debt 500, credit 0
  const c5 = helper.insertCustomer(storeId, 'عميل 5', '770000005', 0);
  helper.payCustomerDebt(storeId, c5.id, 2000, { idempotencyKey: 'C5-ADV' });
  helper.insertManualCreditInvoice(storeId, {
    customerId: c5.id,
    items: [{ product_name: 'أرز', qty: 1, price: 3000 }],
    idempotencyKey: 'C5-INV',
  });
  helper.payCustomerDebt(storeId, c5.id, 500, { idempotencyKey: 'C5-PAY' });
  assert.equal(helper.getCustomerById(storeId, c5.id)!.total_debt, 500);
  assert.equal(helper.getCustomerById(storeId, c5.id)!.credit_balance, 0);
});

test('v1.5.0 Credit Balance: return restores credit ONCE & merge combines both debt and credit', () => {
  const helper = freshDb();
  const { storeId, customer: primary } = setupStoreAndCustomer(helper, 1000, 'أساسي');
  helper.payCustomerDebt(storeId, primary.id, 2500, { idempotencyKey: 'RET-ADV' }); // debt 0, credit 1500
  const prod = helper.insertProduct({
    store_id: storeId,
    name: 'حليب',
    barcode: '123456789012',
    unit_type: 'قطعة',
    cost_price: 800,
    sale_price: 1000,
    quantity: 10,
    min_stock: 1,
    is_active: 1,
  });
  const saleRes = helper.insertManualCreditInvoice(storeId, {
    customerId: primary.id,
    items: [{ product_id: prod.id, product_name: 'حليب', qty: 1, price: 1000 }],
    idempotencyKey: 'RET-INV',
  });
  assert.equal(helper.getCustomerById(storeId, primary.id)!.credit_balance, 500);

  const ret1 = helper.returnFromInvoice({
    store_id: storeId,
    sale_id: saleRes.sale.id,
    customer_id: primary.id,
    product_id: prod.id,
    qty: 1,
    amount: 1000,
  });
  assert.equal(ret1.credit_balance_restored, 1000);
  assert.equal(helper.getCustomerById(storeId, primary.id)!.credit_balance, 1500);

  // Merge secondary customer carrying both debt and credit balance
  const secondary = helper.insertCustomer(storeId, 'مكرر', '770000099', 400);
  helper.payCustomerDebt(storeId, secondary.id, 900, { idempotencyKey: 'SEC-ADV' }); // debt 0, credit 500
  helper.mergeCustomers(storeId, primary.id, secondary.id, 'دمج اختباري');
  const merged = helper.getCustomerById(storeId, primary.id)!;
  assert.equal(merged.credit_balance, 2000);
  assert.equal(merged.total_debt, 0);
});

test('v1.5.0 Google Drive Schema v3 backup, merge dedup & legacy v1/v2 compatibility', async () => {
  const helper = freshDb();
  const { storeId, customer } = setupStoreAndCustomer(helper, 0, 'عميل درايف');
  helper.payCustomerDebt(storeId, customer.id, 3000, { idempotencyKey: 'DRV-ADV-1' });
  const rawState = helper.getRawState();

  const envelope = await createIntegrityBackupEnvelope({
    state: rawState,
    store_id: storeId,
    user_id: storeId,
    device_id: 'dev-1',
  });
  assert.equal(envelope.schemaVersion, CURRENT_BACKUP_SCHEMA_VERSION);
  assert.equal(envelope.schemaVersion, 3);
  const verification = await verifyBackupIntegrity(envelope, { expectedStoreId: storeId });
  assert.equal(verification.valid, true, verification.errors.join(' | '));

  // Re-merging exact same state MUST NOT duplicate credit transactions
  const merged = mergeDriveSnapshotsSafely(rawState, rawState, {
    storeId,
    localDeviceId: 'dev-1',
    remoteDeviceId: 'dev-2',
  });
  assert.equal((merged.mergedState.customer_credit_transactions || []).length, 1);

  // Legacy v2 backup without credit_balance or customer_credit_transactions restores cleanly
  const legacyState = structuredClone(rawState);
  delete legacyState.customer_credit_transactions;
  legacyState.customers = legacyState.customers.map(({ credit_balance: _omit, ...rest }) => rest);
  const normalized = normalizeLegacyCreditBalanceState(legacyState);
  assert.equal(normalized.customers[0].credit_balance, 0);
  assert.deepEqual(normalized.customer_credit_transactions, []);
});

test('v1.5.0 Share URL, Version 1.5.0, Notification Dedup & Recent Activity Sort', () => {
  assert.equal(APP_VERSION, '1.5.0');
  assert.equal(
    OFFICIAL_APK_DOWNLOAD_URL,
    'https://github.com/zynly9785-debug/bagalti-pro/releases/latest/download/baqalaty.apk',
  );
  assert.ok(buildAppShareMessage().includes(OFFICIAL_APK_DOWNLOAD_URL));

  resetSeenNotificationsForTests();
  const k1 = buildNotificationDedupKey({ id: 'notif-abc', title: 'إشعار', body: 'نص' });
  assert.equal(shouldShowNotificationOnce(k1), true);
  assert.equal(shouldShowNotificationOnce(k1), false);

  const cOld = {
    id: 1,
    store_id: 1,
    name: 'قديم',
    phone: '',
    total_debt: 50000,
    registered_at: '2026-12-27 10:00:00',
    last_purchase_at: '2026-12-01 10:00:00',
  };
  const cNewMove = {
    id: 2,
    store_id: 1,
    name: 'أحدث حركة',
    phone: '',
    total_debt: 100,
    registered_at: '2026-01-01 10:00:00',
    last_payment_at: '2026-12-27 12:00:00',
  };
  const sorted = filterAndSortCustomers([cOld, cNewMove], {
    query: '',
    filter: 'all',
    sort: 'recent_activity',
    salesByCustomer: new Map(),
    paymentsByCustomer: new Map(),
  });
  assert.equal(sorted[0].id, 2);
});
