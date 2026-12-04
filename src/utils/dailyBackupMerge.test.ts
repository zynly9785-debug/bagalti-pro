import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DAILY_BACKUP_FOLDER,
  createEmptyDatabaseState,
  getDailyBackupFileName,
  getDailyBackupRelativePath,
  getLocalDateKey,
  mergeBackupSnapshotsWithoutDuplicates,
  msUntilNextLocalMidnight,
  parseBackupJsonText,
  recomputeDailySummary,
  upsertDailyOperation,
  type DailyOperationRecord,
} from './dailyBackupMerge.ts';

test('local date key, folder path, and midnight rollover timing', () => {
  const sampleDate = new Date(2026, 10, 30, 23, 59, 50, 0); // Nov 30, 2026 23:59:50 local
  const key = getLocalDateKey(sampleDate);
  assert.equal(key, '2026-11-30');
  assert.equal(getDailyBackupFileName(key), 'بقالتي_برو_2026-11-30.json');
  assert.equal(getDailyBackupRelativePath(key), `${DAILY_BACKUP_FOLDER}/بقالتي_برو_2026-11-30.json`);

  const msLeft = msUntilNextLocalMidnight(sampleDate);
  // 10 seconds + 100ms = 10,100ms
  assert.ok(msLeft >= 10000 && msLeft <= 10500, `Expected ~10100ms, got ${msLeft}`);
});

test('upsertDailyOperation deduplicates repeated auto/manual operations by op_key', () => {
  let ops: DailyOperationRecord[] = [];

  ops = upsertDailyOperation(ops, {
    op_key: 'sale:1:101',
    type: 'invoice',
    title: 'فاتورة مبيعات #101',
    reference: 'INV-101',
    amount: 2500,
    store_id: 1,
    created_at: '2026-11-30 10:00:00',
    updated_at: '2026-11-30T10:00:00.000Z',
  });

  // Repeated emission or manual sync of same invoice must NOT duplicate
  ops = upsertDailyOperation(ops, {
    op_key: 'sale:1:101',
    type: 'invoice',
    title: 'فاتورة مبيعات #101',
    reference: 'INV-101',
    amount: 2500,
    store_id: 1,
    created_at: '2026-11-30 10:00:00',
    updated_at: '2026-11-30T10:05:00.000Z',
  });

  ops = upsertDailyOperation(ops, {
    op_key: 'payment:1:1',
    type: 'receipt_voucher',
    title: 'سند قبض #1',
    reference: 'RCPT-1',
    amount: 1000,
    store_id: 1,
    created_at: '2026-11-30 11:00:00',
    updated_at: '2026-11-30T11:00:00.000Z',
  });

  ops = upsertDailyOperation(ops, {
    op_key: 'expense:1:1',
    type: 'expense_voucher',
    title: 'سند صرف: كهرباء',
    reference: 'EXP-1',
    amount: 400,
    store_id: 1,
    created_at: '2026-11-30 12:00:00',
    updated_at: '2026-11-30T12:00:00.000Z',
  });

  ops = upsertDailyOperation(ops, {
    op_key: 'return:1:1',
    type: 'return',
    title: 'مرتجع فاتورة #1',
    reference: 'RET-1',
    amount: 300,
    store_id: 1,
    created_at: '2026-11-30 13:00:00',
    updated_at: '2026-11-30T13:00:00.000Z',
  });

  ops = upsertDailyOperation(ops, {
    op_key: 'report:1:1',
    type: 'report',
    title: 'تقرير إغلاق الدرج #1',
    reference: 'SHIFT-1',
    amount: 2500,
    store_id: 1,
    created_at: '2026-11-30 23:00:00',
    updated_at: '2026-11-30T23:00:00.000Z',
  });

  // snapshot_sync does not pollute operation rows
  ops = upsertDailyOperation(ops, {
    op_key: 'snapshot:product:1',
    type: 'snapshot_sync',
    title: 'تحديث منتج',
    amount: 0,
    store_id: 1,
    created_at: '2026-11-30T23:05:00.000Z',
    updated_at: '2026-11-30T23:05:00.000Z',
  });

  assert.equal(ops.length, 5);
  const summary = recomputeDailySummary(ops);
  assert.equal(summary.invoices_count, 1);
  assert.equal(summary.invoices_total, 2500);
  assert.equal(summary.receipt_vouchers_count, 1);
  assert.equal(summary.receipt_vouchers_total, 1000);
  assert.equal(summary.expense_vouchers_count, 1);
  assert.equal(summary.expense_vouchers_total, 400);
  assert.equal(summary.returns_count, 1);
  assert.equal(summary.returns_total, 300);
  assert.equal(summary.reports_count, 1);
});

test('mergeBackupSnapshotsWithoutDuplicates recovers deleted records and prevents duplicates across days and repeated restores', () => {
  const day1 = createEmptyDatabaseState();
  day1.users.push({
    id: 1,
    store_name: 'بقالة الخير',
    owner_name: 'أحمد صالح',
    phone: '777000111',
    password: '',
    governorate: 'صنعاء',
    district: 'السبعين',
    neighborhood: 'حدة',
    pin_code: '',
    subscription_end: 1800000000000,
    role: 'merchant',
    status: 'active',
  });
  day1.products.push({
    id: 1,
    store_id: 1,
    name: 'أرز بسمتي',
    barcode: '62910001',
    unit_type: 'قطعة',
    cost_price: 500,
    sale_price: 700,
    quantity: 20,
    min_stock: 5,
    is_active: 1,
  });
  day1.customers.push({
    id: 1,
    store_id: 1,
    name: 'خالد المعمري',
    phone: '771112233',
    total_debt: 3000,
  });
  day1.sales.push({
    id: 101,
    store_id: 1,
    customer_id: 1,
    customer_name: 'خالد المعمري',
    total_amount: 3000,
    paid_amount: 0,
    remaining_amount: 3000,
    payment_type: 'آجل',
    created_at: '2026-11-29 14:00:00',
  });
  day1.expenses!.push({
    id: 1,
    store_id: 1,
    category: 'إيجار',
    amount: 5000,
    date: '2026-11-29',
    payment_method: 'نقداً',
    created_at: '2026-11-29T15:00:00.000Z',
  });

  // Day 2: sync_id added to product & customer, quantity changed to 17, customer paid 1000, new invoice 102 added
  const day2 = createEmptyDatabaseState();
  day2.users = [...day1.users];
  day2.products.push({
    ...day1.products[0],
    sync_id: 'prod-sync-1',
    quantity: 17,
  });
  day2.customers.push({
    ...day1.customers[0],
    sync_id: 'cust-sync-1',
    total_debt: 2000,
  });
  day2.sales.push({
    ...day1.sales[0],
    paid_amount: 1000,
    remaining_amount: 2000,
  });
  day2.sales.push({
    id: 102,
    store_id: 1,
    customer_id: null,
    total_amount: 1400,
    paid_amount: 1400,
    remaining_amount: 0,
    payment_type: 'نقداً',
    created_at: '2026-11-30 09:30:00',
  });
  day2.customer_payments!.push({
    id: 1,
    store_id: 1,
    customer_id: 1,
    amount: 1000,
    method: 'نقداً',
    created_at: '2026-11-30T09:00:00.000Z',
    receipt_number: 'RCPT-20261130-1-1',
  });
  // Suppose expense #1 was deleted by mistake before Day 2 snapshot!

  // Simulate user wiped local app state completely
  const emptyCurrent = createEmptyDatabaseState();

  const restoredOnce = mergeBackupSnapshotsWithoutDuplicates(emptyCurrent, [
    { state: day2, date: '2026-11-30', updatedAt: '2026-11-30T10:00:00.000Z' },
    { state: day1, date: '2026-11-29', updatedAt: '2026-11-29T23:59:00.000Z' },
  ]);

  assert.equal(restoredOnce.users.length, 1);
  assert.equal(restoredOnce.products.length, 1);
  assert.equal(restoredOnce.products[0].quantity, 17);
  assert.equal(restoredOnce.products[0].sync_id, 'prod-sync-1');
  assert.equal(restoredOnce.customers.length, 1);
  assert.equal(restoredOnce.customers[0].total_debt, 2000);
  assert.equal(restoredOnce.sales.length, 2);
  assert.equal(restoredOnce.sales.find((s) => s.id === 101)?.remaining_amount, 2000);
  assert.equal(restoredOnce.customer_payments?.length, 1);
  // Deleted expense from Day 1 is recovered intact!
  assert.equal(restoredOnce.expenses?.length, 1);
  assert.equal(restoredOnce.expenses?.[0].category, 'إيجار');

  // Repeated restore clicking the button again produces ZERO duplicates
  const restoredTwice = mergeBackupSnapshotsWithoutDuplicates(restoredOnce, [
    { state: day1, date: '2026-11-29', updatedAt: '2026-11-29T23:59:00.000Z' },
    { state: day2, date: '2026-11-30', updatedAt: '2026-11-30T10:00:00.000Z' },
  ]);

  assert.equal(restoredTwice.users.length, 1);
  assert.equal(restoredTwice.products.length, 1);
  assert.equal(restoredTwice.customers.length, 1);
  assert.equal(restoredTwice.sales.length, 2);
  assert.equal(restoredTwice.customer_payments?.length, 1);
  assert.equal(restoredTwice.expenses?.length, 1);
});

test('parseBackupJsonText parses both v2 daily format and legacy zip json format', () => {
  const v2Raw = JSON.stringify({
    app: 'بقالتي برو',
    schema_version: 2,
    date: '2026-11-30',
    store_id: 1,
    created_at: '2026-11-30T00:00:00.100Z',
    updated_at: '2026-11-30T14:20:00.000Z',
    rollover_source: 'midnight',
    daily_operations: [],
    daily_summary: {
      invoices_count: 0,
      invoices_total: 0,
      returns_count: 0,
      returns_total: 0,
      receipt_vouchers_count: 0,
      receipt_vouchers_total: 0,
      expense_vouchers_count: 0,
      expense_vouchers_total: 0,
      reports_count: 0,
    },
    database_snapshot: createEmptyDatabaseState(),
  });

  const parsedV2 = parseBackupJsonText(v2Raw, 'بقالتي_برو_2026-11-30.json');
  assert.equal(parsedV2.snapshot.date, '2026-11-30');
  assert.ok(parsedV2.dailyPayload);

  const legacyRaw = JSON.stringify({
    app: 'بقالتي برو',
    version: 1,
    createdAt: '2026-11-28T18:00:00.000Z',
    storeId: 1,
    data: createEmptyDatabaseState(),
  });

  const parsedLegacy = parseBackupJsonText(legacyRaw, 'نسخة_2026-11-28.zip');
  assert.equal(parsedLegacy.snapshot.date, '2026-11-28');
  assert.equal(parsedLegacy.dailyPayload, undefined);
});
