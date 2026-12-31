import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUsageBreakdownLabel,
  computeLocalStoreUsageSummary,
  formatByteSizeAr,
  formatLastLoginAr,
  formatLoginCountAr,
  resolveCloudStoreTelemetryDisplay,
} from './storeUsageTelemetry.ts';

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

const { db } = await import('../db/sqlite-simulation.ts');

test('formatByteSizeAr and formatLoginCountAr format values cleanly in Arabic', () => {
  assert.equal(formatByteSizeAr(0), '0 بايت');
  assert.equal(formatByteSizeAr(512), '512 بايت');
  assert.equal(formatByteSizeAr(2048), '2.0 كيلوبايت');
  assert.equal(formatByteSizeAr(1024 * 1024 * 1.5), '1.50 ميجابايت');

  assert.equal(formatLoginCountAr(0), '0 مرة');
  assert.equal(formatLoginCountAr(1), 'مرة واحدة');
  assert.equal(formatLoginCountAr(2), 'مرتان');
  assert.equal(formatLoginCountAr(5), '5 مرات');
  assert.equal(formatLoginCountAr(24), '24 مرة');
});

test('formatLastLoginAr handles empty, recent, and dated timestamps', () => {
  const empty = formatLastLoginAr(null);
  assert.equal(empty.hasLoggedIn, false);
  assert.equal(empty.label, 'لم يسجل دخول بعد');

  const now = Date.parse('2026-12-31T12:00:00.000Z');
  const fiveMinsAgo = formatLastLoginAr('2026-12-31T11:55:00.000Z', now);
  assert.equal(fiveMinsAgo.hasLoggedIn, true);
  assert.equal(fiveMinsAgo.label, 'منذ 5 دقائق');
  assert.ok(fiveMinsAgo.detail.includes('·'));
});

test('computeLocalStoreUsageSummary isolates metrics per storeId', () => {
  const state = {
    users: [],
    products: [
      { id: 1, store_id: 1, name: 'حليب', barcode: '111', unit_type: 'قطعة', cost_price: 100, sale_price: 120, quantity: 10, min_stock: 2, is_active: 1 },
      { id: 2, store_id: 2, name: 'سكر', barcode: '222', unit_type: 'قطعة', cost_price: 200, sale_price: 250, quantity: 5, min_stock: 1, is_active: 1 },
    ],
    customers: [{ id: 10, store_id: 1, name: 'عميل ١', phone: '770000001', total_debt: 0 }],
    sales: [{ id: 100, store_id: 1, customer_id: 10, total_amount: 120, paid_amount: 120, remaining_amount: 0, payment_type: 'نقداً', created_at: '2026-12-31T10:00:00Z' }],
    sale_items: [{ id: 1, sale_id: 100, product_id: 1, qty: 1, price: 120 }],
    returns: [],
    subscription_packages: [],
    expenses: [{ id: 1, store_id: 1, category: 'كهرباء', amount: 500, date: '2026-12-31', payment_method: 'نقداً', created_at: '2026-12-31T10:00:00Z' }],
  } as any;

  const store1 = computeLocalStoreUsageSummary(state, 1, { voiceNotesCount: 2, voiceNotesBytes: 300 });
  assert.equal(store1.productsCount, 1);
  assert.equal(store1.salesCount, 1);
  assert.equal(store1.customersCount, 1);
  assert.equal(store1.expensesCount, 1);
  assert.equal(store1.voiceNotesCount, 2);
  assert.equal(store1.totalRecords, 7);
  assert.ok(store1.estimatedBytes > 300);
  assert.equal(buildUsageBreakdownLabel(store1), '1 فاتورة · 1 صنف · 1 عميل');

  const store2 = computeLocalStoreUsageSummary(state, 2);
  assert.equal(store2.productsCount, 1);
  assert.equal(store2.salesCount, 0);
  assert.equal(store2.totalRecords, 1);
});

test('db.registerUser and db.recordUserLogin accurately increment login_count and track last_login_at', () => {
  storage.clear();
  db.restoreFromRawState({
    users: [],
    products: [],
    customers: [],
    sales: [],
    sale_items: [],
    returns: [],
    subscription_packages: [],
  } as any);

  const user = db.registerUser({
    store_name: 'بقالة الأمل',
    owner_name: 'علي محمد احمد صالح',
    phone: '771122334',
    password: '',
    governorate: 'صنعاء',
    district: 'السبعين',
    neighborhood: 'حدة',
    pin_code: '',
  });
  assert.equal(user.login_count, 1);
  assert.ok(user.last_login_at);

  const secondLoginAt = '2026-12-31T15:30:00.000Z';
  const afterSecond = db.recordUserLogin(user.id, secondLoginAt);
  assert.equal(afterSecond?.login_count, 2);
  assert.equal(afterSecond?.last_login_at, secondLoginAt);

  const third = db.recordUserLogin(user.id, '2026-12-31T18:00:00.000Z');
  assert.equal(third?.login_count, 3);
  assert.equal(third?.last_login_at, '2026-12-31T18:00:00.000Z');
});

test('resolveCloudStoreTelemetryDisplay merges Supabase RPC telemetry and store columns cleanly', () => {
  const display = resolveCloudStoreTelemetryDisplay({
    store: {
      login_count: 3,
      last_login_at: '2026-12-30T10:00:00.000Z',
      last_usage_bytes: 1200,
      last_usage_records: 8,
      last_usage_summary: { salesCount: 5, productsCount: 20, customersCount: 4 },
    },
    telemetry: {
      login_count: 7,
      last_login_at: '2026-12-31T14:00:00.000Z',
      sync_rows: 12,
      sync_bytes: 3400,
      backup_rows: 1,
      backup_bytes: 600,
      last_usage_summary: { salesCount: 9, productsCount: 25, customersCount: 6 },
    },
  });

  assert.equal(display.loginCount, 7);
  assert.equal(display.lastLoginAt, '2026-12-31T14:00:00.000Z');
  assert.equal(display.usageBytes, 4000);
  assert.equal(display.totalRecords, 13);
  assert.equal(display.activitySummaryText, '9 فاتورة · 25 صنف · 6 عميل');
});
