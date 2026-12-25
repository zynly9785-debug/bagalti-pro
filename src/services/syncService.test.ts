import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRows,
  compactRecordData,
  computeSyncBackoffMs,
  enqueueOfflineMutations,
  evaluateStorageQuotaStatus,
  loadOfflineSyncQueue,
  mergeRemote,
  saveOfflineSyncQueue,
  sortRowsByDependencyOrder,
} from './syncService.ts';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import { db } from '../db/sqlite-simulation.ts';

const oldTime = '2026-12-01T10:00:00.000Z';
const deleteTime = '2026-12-02T10:00:00.000Z';

function makeState(): DatabaseState {
  return {
    users: [], products: [], customers: [], sales: [], sale_items: [], returns: [], subscription_packages: [], parked_sales: [],
    expenses: [], quick_products: [], customer_payments: [], customer_ledger: [], customer_payment_plans: [], customer_communications: [],
    customer_merge_records: [], drawer_shifts: [], share_outbox: [], store_notifications: [], drawer_close_reports: [], sync_tombstones: [],
  } as unknown as DatabaseState;
}

function deletion(entity: 'customer' | 'expense' | 'quick_product', recordId: string, deletedAt = deleteTime, storeId = 'cloud-store') {
  return {
    store_id: storeId, entity, record_id: recordId, record_data: { _sync_updated_at: deletedAt },
    device_id: 'other-device', updated_at: deletedAt, deleted_at: deletedAt,
  } as const;
}

test('يرفع tombstones كحذف سحابي ولا يخلط tombstone متجر آخر', () => {
  const state = makeState();
  state.sync_tombstones = [
    { store_id: 1, entity: 'customer', sync_id: 'customer-deleted', deleted_at: deleteTime },
    { store_id: 2, entity: 'expense', sync_id: 'other-store-expense', deleted_at: deleteTime },
  ];
  const rows = buildRows(state, { store_preferences_sync_id: 'prefs-1' } as any, 'cloud-store', 1, 'device-1');
  assert.equal(rows.filter((row) => row.deleted_at).length, 1);
  assert.equal(rows.find((row) => row.deleted_at)?.entity, 'customer');
  assert.equal(rows.find((row) => row.deleted_at)?.record_id, 'customer-deleted');
});

test('ينتقل حذف العميل والمصروف والمنتج السريع إلى الجهاز الثاني ويمنع عودتها', () => {
  const state = makeState();
  state.customers = [{ id: 1, store_id: 1, sync_id: 'c-1', name: 'عميل محذوف', _sync_updated_at: oldTime }] as any;
  state.expenses = [{ id: 1, store_id: 1, sync_id: 'e-1', title: 'مصروف محذوف', _sync_updated_at: oldTime }] as any;
  state.quick_products = [{ store_id: 1, product_id: 9, sync_id: 'q-1', _sync_updated_at: oldTime }] as any;
  const remote = [deletion('customer', 'c-1'), deletion('expense', 'e-1'), deletion('quick_product', 'q-1')];

  mergeRemote(state, remote as any, 1);

  assert.equal(state.customers.length, 0);
  assert.equal(state.expenses?.length, 0);
  assert.equal(state.quick_products?.length, 0);
  const uploaded = buildRows(state, { store_preferences_sync_id: 'prefs-1' } as any, 'cloud-store', 1, 'device-2');
  assert.equal(uploaded.some((row) => ['c-1', 'e-1', 'q-1'].includes(row.record_id) && !row.deleted_at), false);
});

test('لا يطبق حذفاً سحابياً على بيانات متجر آخر', () => {
  const state = makeState();
  state.customers = [
    { id: 1, store_id: 1, sync_id: 'same-id', name: 'متجر أول', _sync_updated_at: oldTime },
    { id: 2, store_id: 2, sync_id: 'same-id', name: 'متجر ثانٍ', _sync_updated_at: oldTime },
  ] as any;

  mergeRemote(state, [deletion('customer', 'same-id') as any], 1);

  assert.deepEqual(state.customers.map((customer) => customer.store_id), [2]);
});

test('تعديل محلي أحدث من وقت الحذف يبقى محفوظاً وفق أولوية updated_at', () => {
  const state = makeState();
  state.customers = [{ id: 1, store_id: 1, sync_id: 'c-new', name: 'تعديل حديث', _sync_updated_at: '2026-12-03T10:00:00.000Z' }] as any;

  mergeRemote(state, [deletion('customer', 'c-new') as any], 1);

  assert.equal(state.customers[0].name, 'تعديل حديث');
});

test('الحذف المحلي للعميل والمصروف والمنتج السريع ينشئ tombstones قابلة للمزامنة', () => {
  const state = makeState();
  state.customers = [
    { id: 1, store_id: 1, sync_id: 'c-local', name: 'عميل بلا تاريخ' },
    { id: 2, store_id: 1, sync_id: 'c-with-debt', name: 'عميل عليه رصيد', total_debt: 20, opening_balance: 20 },
  ] as any;
  state.expenses = [{ id: 1, store_id: 1, sync_id: 'e-local', amount: 10, category: 'عام', date: '2026-12-01' }] as any;
  state.products = [{ id: 1, store_id: 1, name: 'منتج سريع', is_active: 1 }] as any;
  state.quick_products = [{ store_id: 1, product_id: 1, sync_id: 'q-local' }] as any;
  db.restoreFromRawState(state);
  const storage = new Map<string, string>([['bagalti_quick_1', '[1]']]);
  (globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };

  db.deleteCustomerSafely(1, 1);
  assert.throws(() => db.deleteCustomerSafely(1, 2), /سجلات مالية/);
  db.deleteExpense(1, 1);
  db.toggleQuickProduct(1, 1);

  const tombstones = db.getRawState().sync_tombstones || [];
  assert.deepEqual(tombstones.map((row) => `${row.entity}:${row.sync_id}`).sort(), ['customer:c-local', 'expense:e-local', 'quick_product:q-local']);
  assert.equal(db.getCustomerById(1, 2)?.total_debt, 20);
});

test('ترتيب الاعتمادية يرفع product و customer و sale قبل sale_item و return', () => {
  const unsorted = [
    { store_id: 's', entity: 'return', record_id: 'r1', record_data: { _sync_updated_at: oldTime }, device_id: 'd' },
    { store_id: 's', entity: 'sale_item', record_id: 'si1', record_data: { _sync_updated_at: oldTime }, device_id: 'd' },
    { store_id: 's', entity: 'sale', record_id: 'sa1', record_data: { _sync_updated_at: oldTime }, device_id: 'd' },
    { store_id: 's', entity: 'customer', record_id: 'c1', record_data: { _sync_updated_at: oldTime }, device_id: 'd' },
    { store_id: 's', entity: 'product', record_id: 'p1', record_data: { _sync_updated_at: oldTime }, device_id: 'd' },
  ] as any;
  const sorted = sortRowsByDependencyOrder(unsorted);
  assert.deepEqual(sorted.map((r) => r.entity), ['product', 'customer', 'sale', 'sale_item', 'return']);
});

test('ضغط الحقول يزيل الفارغ/null غير المطلوب ويحافظ على الأصفار والروابط', () => {
  const compacted = compactRecordData({
    name: 'سكر',
    quantity: 0,
    notes: '',
    address: '',
    sku: undefined,
    extra: null,
    _customer_sync_id: null,
  });
  assert.equal(compacted.name, 'سكر');
  assert.equal(compacted.quantity, 0);
  assert.equal('notes' in compacted, false);
  assert.equal('sku' in compacted, false);
  assert.equal('extra' in compacted, false);
  assert.equal('_customer_sync_id' in compacted, true);
});

test('exponential backoff يزيد تدريجياً مع سقف 5 دقائق و jitter محدود', () => {
  assert.equal(computeSyncBackoffMs(0, () => 0), 5_000);
  assert.equal(computeSyncBackoffMs(1, () => 0), 10_000);
  assert.equal(computeSyncBackoffMs(3, () => 0), 40_000);
  assert.ok(computeSyncBackoffMs(20, () => 1) <= 300_000);
});

test('طابور الأوفلاين يمنع تكرار نفس السجل باستخدام idempotencyKey', () => {
  saveOfflineSyncQueue([]);
  enqueueOfflineMutations([
    { store_id: 's', entity: 'sale', record_id: 'sale-1', record_data: { _sync_updated_at: oldTime }, device_id: 'd' },
    { store_id: 's', entity: 'sale', record_id: 'sale-1', record_data: { _sync_updated_at: deleteTime }, device_id: 'd' },
  ] as any);
  const queue = loadOfflineSyncQueue();
  assert.equal(queue.length, 1);
  assert.equal(queue[0].idempotencyKey, 'sale:sale-1');
  assert.equal(queue[0].updatedAt, deleteTime);
  saveOfflineSyncQueue([]);
});

test('مراقبة سعة 1GB تعطي تحذيرات واضحة عند 70% و 85% و 95% بدون حذف بيانات', () => {
  const gb = 1024 * 1024 * 1024;
  assert.equal(evaluateStorageQuotaStatus(gb * 0.2, gb).level, 'ok');
  assert.equal(evaluateStorageQuotaStatus(gb * 0.72, gb).level, 'warning');
  assert.equal(evaluateStorageQuotaStatus(gb * 0.88, gb).level, 'high');
  assert.equal(evaluateStorageQuotaStatus(gb * 0.96, gb).level, 'critical');
  assert.ok(evaluateStorageQuotaStatus(gb * 0.96, gb).warningAr?.includes('95%'));
});
