import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_PERSISTED_ENTITIES,
  NativeSqliteStore,
  SYNC_OUTBOX_SEQ_META_KEY,
  type SqliteDatabaseLike,
} from './NativeSqliteStore.ts';
import { SQLiteDatabaseHelper, type DatabaseState } from './sqlite-simulation.ts';

type RecordRow = { entity: string; store_id: number; record_id: string; payload_json: string };
type OutboxRow = {
  event_id: string;
  device_seq: number;
  entity: string;
  store_id: number;
  record_id: string;
  operation: 'create' | 'update' | 'delete';
  payload_hash: string;
  payload_json: string | null;
  created_at: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  last_error: string | null;
};

interface DbSnapshot {
  records: Map<string, RecordRow>;
  metadata: Map<string, string>;
  preferences: Map<string, string>;
  outbox: Map<string, OutboxRow>;
  outboxSeqs: Set<number>;
}

/**
 * Deterministic in-memory transactional SQLite double supporting BEGIN/COMMIT/ROLLBACK,
 * PRIMARY KEY & UNIQUE constraints, and fault injection on any statement.
 */
function createFakeSqliteDb(options?: { failWhen?: (sql: string, values: unknown[]) => string | null }) {
  let state: DbSnapshot = {
    records: new Map(),
    metadata: new Map(),
    preferences: new Map(),
    outbox: new Map(),
    outboxSeqs: new Set(),
  };
  let txBackup: DbSnapshot | null = null;
  let inTx = false;
  let hasOutboxTable = false;
  let failOnceMessage: { match: string; message: string } | null = null;
  let failOnHook = options?.failWhen;

  const cloneSnapshot = (src: DbSnapshot): DbSnapshot => ({
    records: new Map(Array.from(src.records.entries()).map(([k, v]) => [k, { ...v }])),
    metadata: new Map(src.metadata),
    preferences: new Map(src.preferences),
    outbox: new Map(Array.from(src.outbox.entries()).map(([k, v]) => [k, { ...v }])),
    outboxSeqs: new Set(src.outboxSeqs),
  });

  const recKey = (entity: string, storeId: number, recordId: string) => `${entity}\u0000${storeId}\u0000${recordId}`;

  const db: SqliteDatabaseLike = {
    async execute(statements: string) {
      if (statements.includes('CREATE TABLE IF NOT EXISTS sync_outbox')) {
        hasOutboxTable = true;
      }
    },
    async beginTransaction() {
      if (inTx) throw new Error('Nested transaction not allowed');
      inTx = true;
      txBackup = cloneSnapshot(state);
    },
    async commitTransaction() {
      if (!inTx) throw new Error('No active transaction');
      if (failOnceMessage && failOnceMessage.match === 'COMMIT') {
        const msg = failOnceMessage.message;
        failOnceMessage = null;
        throw new Error(msg);
      }
      inTx = false;
      txBackup = null;
    },
    async rollbackTransaction() {
      if (!inTx) return;
      if (txBackup) state = txBackup;
      txBackup = null;
      inTx = false;
    },
    async query(statement: string, values: unknown[] = []) {
      const sql = statement.trim();
      if (sql.includes("FROM app_metadata WHERE key = 'state_schema_version'")) {
        const v = state.metadata.get('state_schema_version');
        return { values: v !== undefined ? [{ value: v }] : [] };
      }
      if (sql.includes('FROM app_metadata WHERE key = ?')) {
        const v = state.metadata.get(String(values[0]));
        return { values: v !== undefined ? [{ value: v }] : [] };
      }
      if (sql.includes('SELECT COALESCE(MAX(device_seq), 0) AS max_seq FROM sync_outbox')) {
        if (!hasOutboxTable) throw new Error('no such table: sync_outbox');
        let max = 0;
        for (const seq of state.outboxSeqs) if (seq > max) max = seq;
        return { values: [{ max_seq: max }] };
      }
      if (sql.includes('FROM app_records')) {
        const rows = Array.from(state.records.values()).sort((a, b) =>
          a.entity.localeCompare(b.entity) || a.store_id - b.store_id || a.record_id.localeCompare(b.record_id),
        );
        return { values: rows.map((r) => ({ ...r })) };
      }
      if (sql.includes('FROM app_preferences')) {
        return {
          values: Array.from(state.preferences.entries()).map(([key, value_json]) => ({ key, value_json })),
        };
      }
      if (sql.includes('SELECT 1 AS found FROM sync_outbox WHERE event_id = ?')) {
        return { values: state.outbox.has(String(values[0])) ? [{ found: 1 }] : [] };
      }
      if (sql.includes('FROM sync_outbox WHERE status = ?')) {
        const target = String(values[0]);
        const rows = Array.from(state.outbox.values())
          .filter((r) => r.status === target)
          .sort((a, b) => a.device_seq - b.device_seq);
        return { values: rows.map((r) => ({ ...r })) };
      }
      if (sql.includes('FROM sync_outbox')) {
        const rows = Array.from(state.outbox.values()).sort((a, b) => a.device_seq - b.device_seq);
        return { values: rows.map((r) => ({ ...r })) };
      }
      throw new Error(`Unsupported query in fake SQLite: ${sql}`);
    },
    async run(statement: string, values: unknown[] = [], transaction = true) {
      if (transaction && inTx) throw new Error('Statement attempted nested transaction inside active transaction');
      const sql = statement.trim();
      if (failOnceMessage && sql.includes(failOnceMessage.match)) {
        const msg = failOnceMessage.message;
        failOnceMessage = null;
        throw new Error(msg);
      }
      if (failOnHook) {
        const msg = failOnHook(sql, values);
        if (msg) throw new Error(msg);
      }

      if (sql.startsWith('DELETE FROM app_records;')) {
        state.records.clear();
        return;
      }
      if (sql.startsWith('DELETE FROM app_records WHERE entity = ?')) {
        state.records.delete(recKey(String(values[0]), Number(values[1]), String(values[2])));
        return;
      }
      if (sql.startsWith('INSERT INTO app_records')) {
        const row: RecordRow = {
          entity: String(values[0]),
          store_id: Number(values[1]),
          record_id: String(values[2]),
          payload_json: String(values[3]),
        };
        state.records.set(recKey(row.entity, row.store_id, row.record_id), row);
        return;
      }
      if (sql.includes('INSERT INTO app_metadata') && sql.includes('DO NOTHING')) {
        const key = String(values[0]);
        if (!state.metadata.has(key)) state.metadata.set(key, String(values[1]));
        return;
      }
      if (sql.includes('INSERT INTO app_metadata')) {
        state.metadata.set(String(values[0]), String(values[1]));
        return;
      }
      if (sql.includes('INSERT INTO app_preferences')) {
        state.preferences.set(String(values[0]), String(values[1]));
        return;
      }
      if (sql.startsWith('DELETE FROM app_preferences WHERE key = ?')) {
        state.preferences.delete(String(values[0]));
        return;
      }
      if (sql.includes('INSERT OR IGNORE INTO sync_outbox')) {
        const eventId = String(values[0]);
        const seq = Number(values[1]);
        if (state.outbox.has(eventId)) return;
        if (state.outboxSeqs.has(seq)) throw new Error(`UNIQUE constraint failed: sync_outbox.device_seq=${seq}`);
        state.outbox.set(eventId, {
          event_id: eventId,
          device_seq: seq,
          entity: String(values[2]),
          store_id: Number(values[3]),
          record_id: String(values[4]),
          operation: values[5] as OutboxRow['operation'],
          payload_hash: String(values[6]),
          payload_json: values[7] === null ? null : String(values[7]),
          created_at: String(values[8]),
          status: values[9] as OutboxRow['status'],
          attempts: Number(values[10] || 0),
          last_error: values[11] === null ? null : String(values[11]),
        });
        state.outboxSeqs.add(seq);
        return;
      }
      if (sql.startsWith('UPDATE sync_outbox SET status = ?')) {
        const row = state.outbox.get(String(values[3]));
        if (row) {
          const nextStatus = String(values[0]) as OutboxRow['status'];
          row.status = nextStatus;
          if (String(values[1]) === 'failed') row.attempts += 1;
          row.last_error = values[2] === null ? null : String(values[2]);
        }
        return;
      }
      throw new Error(`Unsupported run in fake SQLite: ${sql}`);
    },
  };

  return {
    db,
    getSnapshot: () => cloneSnapshot(state),
    seedLegacyData: (records: RecordRow[], prefs: Record<string, unknown> = {}) => {
      for (const r of records) state.records.set(recKey(r.entity, r.store_id, r.record_id), { ...r });
      state.metadata.set('state_schema_version', '1');
      for (const [k, v] of Object.entries(prefs)) state.preferences.set(k, JSON.stringify(v));
      hasOutboxTable = false;
    },
    failOnce: (match: string, message = 'SQLITE_IOERR: simulated disk failure') => {
      failOnceMessage = { match, message };
    },
    setFailHook: (hook: typeof failOnHook) => {
      failOnHook = hook;
    },
    isInTransaction: () => inTx,
    isOutboxMigrated: () => hasOutboxTable,
  };
}

function emptyDbState(): DatabaseState {
  return {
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
    customer_payment_plans: [],
    customer_communications: [],
    customer_merge_records: [],
    drawer_shifts: [],
    quick_products: [],
    share_outbox: [],
    store_notifications: [],
    drawer_close_reports: [],
    sync_tombstones: [],
  };
}

test('non-destructive migration creates sync_outbox without wiping legacy app_records or preferences', async () => {
  const fake = createFakeSqliteDb();
  fake.seedLegacyData(
    [
      {
        entity: 'products',
        store_id: 1,
        record_id: '10',
        payload_json: JSON.stringify({ id: 10, store_id: 1, name: 'سكر قديم', barcode: '111', purchase_price: 500, sell_price: 600, stock_qty: 20, unit: 'كيس', is_active: 1 }),
      },
    ],
    { store_id: 1, currency_symbol: 'ر.ي' },
  );

  const store = new NativeSqliteStore();
  await store.openWithDatabase(fake.db);
  assert.equal(fake.isOutboxMigrated(), true);

  const loaded = await store.loadState<DatabaseState>();
  assert.equal(loaded?.products.length, 1);
  assert.equal(loaded?.products[0].name, 'سكر قديم');

  const prefs = await store.loadPreferences<Record<string, unknown>>();
  assert.equal(prefs?.currency_symbol, 'ر.ي');
  assert.equal(await store.getCurrentDeviceSeq(), 0);
  assert.equal((await store.getSyncOutboxEvents()).length, 0);
});

test('write failure inside sync_outbox rolls back app_records, sync_outbox, and device_seq atomically without swallowing error', async () => {
  const fake = createFakeSqliteDb();
  const store = new NativeSqliteStore();
  await store.openWithDatabase(fake.db);

  const base = emptyDbState();
  const withProd = {
    ...base,
    products: [{ id: 1, store_id: 1, name: 'شاي', barcode: '123', unit_type: 'قطعة' as const, cost_price: 100, sale_price: 150, quantity: 5, min_stock: 1, is_active: 1 }],
  };

  fake.failOnce('INSERT OR IGNORE INTO sync_outbox', 'SQLITE_FULL: outbox insert failed');
  await assert.rejects(
    () => store.saveStateDelta(base, withProd, { txId: 'tx_fail_1' }),
    /SQLITE_FULL/,
  );

  assert.equal(fake.isInTransaction(), false);
  const snap = fake.getSnapshot();
  assert.equal(snap.records.size, 0);
  assert.equal(snap.outbox.size, 0);
  assert.equal(snap.metadata.get(SYNC_OUTBOX_SEQ_META_KEY), '0');
  await assert.rejects(() => store.flush(), /SQLITE_FULL/);
});

test('duplicate event_id retry is prevented with zero duplicate rows and zero device_seq gaps', async () => {
  const fake = createFakeSqliteDb();
  const store = new NativeSqliteStore();
  await store.openWithDatabase(fake.db);

  const base = emptyDbState();
  const next = {
    ...base,
    products: [{ id: 1, store_id: 1, name: 'حليب', barcode: '777', unit_type: 'قطعة' as const, cost_price: 200, sale_price: 250, quantity: 10, min_stock: 2, is_active: 1 }],
  };

  await store.saveStateDelta(base, next, { txId: 'tx_fixed_retry', createdAt: '2026-12-24T10:00:00.000Z' });
  await store.saveStateDelta(base, next, { txId: 'tx_fixed_retry', createdAt: '2026-12-24T10:00:05.000Z' });

  const events = await store.getSyncOutboxEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].device_seq, 1);
  assert.equal(await store.getCurrentDeviceSeq(), 1);

  // Legitimate round-trip price change (250 -> 300 -> 250) with distinct txIds records all changes monotonically.
  const priceUp = { ...next, products: [{ ...next.products[0], sale_price: 300 }] };
  const priceBack = { ...next, products: [{ ...next.products[0], sale_price: 250 }] };
  await store.saveStateDelta(next, priceUp, { txId: 'tx_price_up' });
  await store.saveStateDelta(priceUp, priceBack, { txId: 'tx_price_back' });

  const allEvents = await store.getSyncOutboxEvents();
  assert.equal(allEvents.length, 3);
  assert.deepEqual(allEvents.map((e) => e.device_seq), [1, 2, 3]);
  assert.deepEqual(allEvents.map((e) => e.operation), ['create', 'update', 'update']);
});

test('covers CREATE, UPDATE, and DELETE atomically across ALL 20 persisted entities and strips user secrets from outbox', async () => {
  const fake = createFakeSqliteDb();
  const store = new NativeSqliteStore();
  await store.openWithDatabase(fake.db);

  const empty = emptyDbState();
  const customerBase = { id: 1, store_id: 1, name: 'خالد', phone: '770000111', total_debt: 0 };
  const populated: DatabaseState = {
    users: [{ id: 1, store_name: 'متجر', owner_name: 'محمد أحمد علي سالم', phone: '771112233', password: 'secret', pin_code: '9999', governorate: 'صنعاء', district: 'التحرير', neighborhood: 'الروضة', role: 'merchant', status: 'active', subscription_end: Date.now() + 86400000 }],
    products: [{ id: 1, store_id: 1, name: 'أرز', barcode: '1', unit_type: 'قطعة', cost_price: 100, sale_price: 120, quantity: 10, min_stock: 2, is_active: 1 }],
    customers: [customerBase],
    sales: [{ id: 1, store_id: 1, customer_id: 1, total_amount: 120, paid_amount: 120, remaining_amount: 0, payment_type: 'نقداً', created_at: '2026-12-24 10:00:00' }],
    sale_items: [{ id: 1, sale_id: 1, product_id: 1, qty: 1, price: 120 }],
    returns: [{ id: 1, store_id: 1, sale_id: 1, customer_id: 1, product_id: 1, qty: 1, amount: 10, type: 'invoice', created_at: '2026-12-24 10:05:00' }],
    subscription_packages: [{ id: 1, name: 'شهري', duration_days: 30, price: 1000, description: 'خطة', is_active: 1 }],
    parked_sales: [{ id: 'pk-1', store_id: 1, cart: [], customer_name: 'معلقة', discount: 0, created_at: '2026-12-24 10:06:00' }],
    expenses: [{ id: 1, store_id: 1, category: 'كهرباء', amount: 500, date: '2026-12-24', payment_method: 'نقداً', notes: 'فاتورة', created_at: '2026-12-24 10:07:00' }],
    customer_payments: [{ id: 1, store_id: 1, customer_id: 1, amount: 50, method: 'نقداً', receipt_number: 'R-1', created_at: '2026-12-24 10:08:00' }],
    customer_ledger: [{ id: 1, store_id: 1, customer_id: 1, date: '2026-12-24', kind: 'payment', reference: 'R-1', description: 'سداد', debit: 0, credit: 50 }],
    customer_payment_plans: [{ id: 1, store_id: 1, customer_id: 1, title: 'خطة', installments: [], created_at: '2026-12-24 10:09:00' }],
    customer_communications: [{ id: 1, store_id: 1, customer_id: 1, date: '2026-12-24', method: 'واتساب', subject: 'تذكير' }],
    customer_merge_records: [{ id: 1, store_id: 1, primary_customer_id: 1, merged_customer_id: 2, merged_customer_snapshot: { ...customerBase, id: 2, name: 'قديم' }, created_at: '2026-12-24 10:11:00' }],
    drawer_shifts: [{ id: 1, store_id: 1, operator_name: 'محمد', opening_amount: 1000, opening_at: '2026-12-24 08:00:00', status: 'open' }],
    quick_products: [{ store_id: 1, product_id: 1, sync_id: 'qp-1' }],
    share_outbox: [{ id: 'so-1', store_id: 1, title: 'إيصال', message_text: 'نص', channel: 'whatsapp', status: 'pending', created_at: '2026-12-24 10:12:00' }],
    store_notifications: [{ id: 1, store_id: 1, title: 'تنبيه', message: 'رسالة', kind: 'message', sender: 'الإدارة', created_at: '2026-12-24 10:13:00', read_at: null }],
    drawer_close_reports: [{ id: 1, store_id: 1, shift_id: 1, operator_name: 'محمد', closed_by: 'محمد', opening_at: '2026-12-24 08:00:00', closing_at: '2026-12-24 22:00:00', opening_amount: 1000, closing_amount: 1120, expected_cash: 1120, cash_variance: 0, total_sales_volume: 120, total_cash_sales: 120, total_credit_sales: 0, total_network_sales: 0, cash_payments: 0, total_returns_amount: 0, total_expenses_amount: 0, sales_count: 1, returns_count: 0, expenses_count: 0, payments_count: 0, report_text: 'تقرير', is_immutable: true }],
    sync_tombstones: [{ store_id: 1, entity: 'expense', sync_id: 'exp-9', deleted_at: '2026-12-24 10:14:00' }],
  };

  // CREATE all 20
  await store.saveStateDelta(empty, populated, { txId: 'tx_all_create' });
  const createEvents = await store.getSyncOutboxEvents();
  assert.equal(createEvents.length, ALL_PERSISTED_ENTITIES.length);
  assert.deepEqual(
    new Set(createEvents.map((e) => e.entity)),
    new Set(ALL_PERSISTED_ENTITIES),
  );
  assert.equal(createEvents.every((e) => e.operation === 'create'), true);

  const userCreateEvent = createEvents.find((e) => e.entity === 'users');
  assert.ok(userCreateEvent?.payload_json);
  assert.equal(userCreateEvent!.payload_json!.includes('secret'), false);
  assert.equal(userCreateEvent!.payload_json!.includes('9999'), false);

  // UPDATE all 20
  const updated: DatabaseState = {
    users: [{ ...populated.users[0], store_name: 'متجر محدث' }],
    products: [{ ...populated.products[0], sale_price: 135 }],
    customers: [{ ...populated.customers[0], name: 'خالد محدث' }],
    sales: [{ ...populated.sales[0], notes: 'ملاحظة' }],
    sale_items: [{ ...populated.sale_items[0], qty: 2 }],
    returns: [{ ...populated.returns[0], amount: 20 }],
    subscription_packages: [{ ...populated.subscription_packages[0], price: 1200 }],
    parked_sales: [{ ...populated.parked_sales![0], customer_name: 'معلقة محدثة' }],
    expenses: [{ ...populated.expenses![0], amount: 650 }],
    customer_payments: [{ ...populated.customer_payments![0], amount: 75 }],
    customer_ledger: [{ ...populated.customer_ledger![0], credit: 75 }],
    customer_payment_plans: [{ ...populated.customer_payment_plans![0], title: 'خطة محدثة' }],
    customer_communications: [{ ...populated.customer_communications![0], subject: 'محدث' }],
    customer_merge_records: [{ ...populated.customer_merge_records![0], reason: 'دمج' }],
    drawer_shifts: [{ ...populated.drawer_shifts![0], status: 'closed' }],
    quick_products: [{ ...populated.quick_products![0], sync_id: 'qp-1-updated' }],
    share_outbox: [{ ...populated.share_outbox![0], status: 'sent' }],
    store_notifications: [{ ...populated.store_notifications![0], read_at: '2026-12-24 11:00:00' }],
    drawer_close_reports: [{ ...populated.drawer_close_reports![0], cash_variance: 5 }],
    sync_tombstones: [{ ...populated.sync_tombstones![0], deleted_at: '2026-12-24 11:05:00' }],
  };

  await store.saveStateDelta(populated, updated, { txId: 'tx_all_update' });
  const afterUpdate = await store.getSyncOutboxEvents();
  const updateEvents = afterUpdate.filter((e) => e.operation === 'update');
  assert.equal(updateEvents.length, ALL_PERSISTED_ENTITIES.length);

  // DELETE all 20
  await store.saveStateDelta(updated, empty, { txId: 'tx_all_delete' });
  const afterDelete = await store.getSyncOutboxEvents();
  const deleteEvents = afterDelete.filter((e) => e.operation === 'delete');
  assert.equal(deleteEvents.length, ALL_PERSISTED_ENTITIES.length);
  const deletedSaleItem = deleteEvents.find((e) => e.entity === 'sale_items');
  assert.equal(deletedSaleItem?.store_id, 1);
  assert.equal(afterDelete.length, ALL_PERSISTED_ENTITIES.length * 3);
  assert.equal(await store.getCurrentDeviceSeq(), ALL_PERSISTED_ENTITIES.length * 3);
});

test('SQLiteDatabaseHelper rolls back in-memory state on SQLite failure and survives simulated app restart after flush', async () => {
  const fake = createFakeSqliteDb();
  const store = new NativeSqliteStore();
  await store.openWithDatabase(fake.db);

  const helper = new SQLiteDatabaseHelper({ nativeStore: store, isNativeOverride: true });
  await helper.initialize();

  const user = helper.registerUser({
    store_name: 'بقالة السلام',
    owner_name: 'علي حسن سالم محمد',
    phone: '771234567',
    password: '',
    pin_code: '',
    governorate: 'صنعاء',
    district: 'السبعين',
    neighborhood: 'حدة',
  });
  helper.insertProduct({
    store_id: user.id,
    name: 'سكر',
    barcode: '1001',
    unit_type: 'قطعة',
    cost_price: 200,
    sale_price: 250,
    quantity: 10,
    min_stock: 2,
    is_active: 1,
  });
  helper.insertCustomer(user.id, 'سعيد', '779998877', 0);
  helper.insertExpense({ store_id: user.id, category: 'نقل', amount: 300, date: '2026-12-24', payment_method: 'نقداً', notes: 'توصيل' });
  helper.parkSale({ id: 'p-1', store_id: user.id, cart: [], customer_name: 'سلة', discount: 0, created_at: '2026-12-24 12:00:00' });
  helper.removeParkedSale('p-1');
  helper.enqueueShareOutbox(user.id, { title: 'فاتورة', message_text: 'تفاصيل', channel: 'whatsapp', status: 'pending' });
  assert.equal(helper.getWriteDurabilityStatus().isDurable, false);
  await helper.flushPendingWrites();

  assert.equal(helper.getWriteDurabilityStatus().isDurable, true);
  const eventsBeforeFail = await helper.getSyncOutboxEvents();
  assert.ok(eventsBeforeFail.length >= 7);

  // Inject failure on next insert and confirm in-memory rollback + non-swallowed flush error.
  fake.failOnce('INSERT INTO app_records', 'SQLITE_CORRUPT: disk write failed');
  helper.insertProduct({
    store_id: user.id,
    name: 'منتج فاشل',
    barcode: '9999',
    unit_type: 'قطعة',
    cost_price: 10,
    sale_price: 20,
    quantity: 1,
    min_stock: 1,
    is_active: 1,
  });
  await assert.rejects(() => helper.flushPendingWrites(), /SQLITE_CORRUPT/);
  assert.equal(helper.getProducts(user.id).some((p) => p.name === 'منتج فاشل'), false);
  assert.equal((await helper.getSyncOutboxEvents()).length, eventsBeforeFail.length);

  // Simulate preference failure rollback.
  const prevCurrency = helper.getSharedPreferences().currency_symbol;
  fake.failOnce('INSERT INTO app_preferences', 'SQLITE_READONLY: prefs locked');
  helper.saveSharedPreferences({ currency_symbol: 'USD' });
  await assert.rejects(() => helper.flushPendingWrites(), /SQLITE_READONLY/);
  assert.equal(helper.getSharedPreferences().currency_symbol, prevCurrency);

  // Simulate full app close & reopen over the committed SQLite DB image.
  const reopenedStore = new NativeSqliteStore();
  await reopenedStore.openWithDatabase(fake.db);
  const reopenedHelper = new SQLiteDatabaseHelper({ nativeStore: reopenedStore, isNativeOverride: true });
  await reopenedHelper.initialize();

  assert.equal(reopenedHelper.getProducts(user.id).length, 1);
  assert.equal(reopenedHelper.getProducts(user.id)[0].name, 'سكر');
  assert.equal((await reopenedHelper.getSyncOutboxEvents()).length, eventsBeforeFail.length);
  const seqBeforeNewWrite = await reopenedHelper.getCurrentDeviceSeq();

  // Subsequent write after restart continues monotonic device_seq without collision or duplicate.
  reopenedHelper.updateProduct(user.id, helper.getProducts(user.id)[0].id, { sale_price: 275 });
  await reopenedHelper.flushPendingWrites();
  assert.equal(await reopenedHelper.getCurrentDeviceSeq(), seqBeforeNewWrite + 1);
});

test('markOutboxEventStatus tracks failed attempts and transitions cleanly without altering device_seq', async () => {
  const fake = createFakeSqliteDb();
  const store = new NativeSqliteStore();
  await store.openWithDatabase(fake.db);

  const base = emptyDbState();
  const next = {
    ...base,
    expenses: [{ id: 1, store_id: 1, category: 'ماء', amount: 150, date: '2026-12-24', payment_method: 'نقداً', notes: '', created_at: '2026-12-24 12:00:00' }],
  };
  await store.saveStateDelta(base, next, { txId: 'tx_status_1' });
  const [evt] = await store.getSyncOutboxEvents('pending');
  assert.ok(evt);

  await store.markOutboxEventStatus(evt.event_id, 'failed', 'network timeout');
  const [failedEvt] = await store.getSyncOutboxEvents('failed');
  assert.equal(failedEvt.attempts, 1);
  assert.equal(failedEvt.last_error, 'network timeout');

  await store.markOutboxEventStatus(evt.event_id, 'sent', null);
  assert.equal((await store.getSyncOutboxEvents('pending')).length, 0);
  const [sentEvt] = await store.getSyncOutboxEvents('sent');
  assert.equal(sentEvt.device_seq, evt.device_seq);
});

async function seedStoreWithProductAndCustomer(fake: ReturnType<typeof createFakeSqliteDb>) {
  const store = new NativeSqliteStore();
  await store.openWithDatabase(fake.db);
  const helper = new SQLiteDatabaseHelper({ nativeStore: store, isNativeOverride: true });
  await helper.initialize();

  const user = await helper.runCriticalWrite(() =>
    helper.registerUser({
      store_name: 'بقالة النور',
      owner_name: 'سالم محمد علي ناصر',
      phone: '771000200',
      password: '',
      pin_code: '',
      governorate: 'صنعاء',
      district: 'معين',
      neighborhood: 'السنينة',
    }),
  );
  const product = await helper.runCriticalWrite(() =>
    helper.insertProduct({
      store_id: user.id,
      name: 'دقيق أبيض',
      barcode: '2002',
      unit_type: 'قطعة',
      cost_price: 1000,
      sale_price: 1200,
      quantity: 20,
      min_stock: 2,
      is_active: 1,
    }),
  );
  const customer = await helper.runCriticalWrite(() =>
    helper.insertCustomer(user.id, 'عبد الله', '775551100', 0),
  );
  return { store, helper, user, product, customer };
}

test('two concurrent completeSale calls via runCriticalWrite serialize safely with zero lost updates and monotonic device_seq', async () => {
  const fake = createFakeSqliteDb();
  const { helper, user, product, customer } = await seedStoreWithProductAndCustomer(fake);

  const [sale1, sale2] = await Promise.all([
    helper.runCriticalWrite(() =>
      helper.completeSale({
        store_id: user.id,
        customer_id: customer.id,
        total_amount: 3600,
        paid_amount: 1000,
        remaining_amount: 2600,
        payment_type: 'آجل',
        items: [{ product_id: product.id, product_name: product.name, qty: 3, price: 1200 }],
      }),
    ),
    helper.runCriticalWrite(() =>
      helper.completeSale({
        store_id: user.id,
        customer_id: customer.id,
        total_amount: 6000,
        paid_amount: 2000,
        remaining_amount: 4000,
        payment_type: 'آجل',
        items: [{ product_id: product.id, product_name: product.name, qty: 5, price: 1200 }],
      }),
    ),
  ]);

  assert.notEqual(sale1.sale.id, sale2.sale.id);
  assert.equal(helper.getSales(user.id).length, 2);
  // Stock must reflect BOTH sales: 20 - 3 - 5 = 12
  assert.equal(helper.getProducts(user.id).find((p) => p.id === product.id)?.quantity, 12);
  // Debt must reflect BOTH credit remainders: 2600 + 4000 = 6600
  assert.equal(helper.getCustomerById(user.id, customer.id)?.total_debt, 6600);

  const events = await helper.getSyncOutboxEvents();
  const seqs = events.map((e) => e.device_seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1));

  // Verify persistence survives reopen
  const reopenedStore = new NativeSqliteStore();
  await reopenedStore.openWithDatabase(fake.db);
  const reopenedHelper = new SQLiteDatabaseHelper({ nativeStore: reopenedStore, isNativeOverride: true });
  await reopenedHelper.initialize();
  assert.equal(reopenedHelper.getSales(user.id).length, 2);
  assert.equal(reopenedHelper.getProducts(user.id).find((p) => p.id === product.id)?.quantity, 12);
  assert.equal(reopenedHelper.getCustomerById(user.id, customer.id)?.total_debt, 6600);
});

test('overlapping queued write B is blocked when earlier write A fails, preventing corrupt delta commits', async () => {
  const fake = createFakeSqliteDb();
  const { helper, user, product } = await seedStoreWithProductAndCustomer(fake);
  const outboxCountBefore = (await helper.getSyncOutboxEvents()).length;
  const priceBefore = product.sale_price;

  // Fail Write A inside SQLite; Write B is queued synchronously right after A.
  fake.failOnce('INSERT INTO app_records', 'SQLITE_BUSY: write A failed');
  helper.updateProduct(user.id, product.id, { sale_price: 9999 });
  helper.insertExpense({
    store_id: user.id,
    category: 'وقود',
    amount: 400,
    date: '2026-12-24',
    payment_method: 'نقداً',
    notes: 'مصروف بعد فشل',
  });

  await assert.rejects(() => helper.flushPendingWrites(), /SQLITE_BUSY/);

  // Neither A nor B may be committed in SQLite or remain in memory.
  assert.equal(helper.getProducts(user.id).find((p) => p.id === product.id)?.sale_price, priceBefore);
  assert.equal(helper.getExpenses(user.id).length, 0);
  assert.equal((await helper.getSyncOutboxEvents()).length, outboxCountBefore);

  // Subsequent clean critical write after flush clears poisonError must commit cleanly.
  await helper.runCriticalWrite(() =>
    helper.insertExpense({
      store_id: user.id,
      category: 'وقود',
      amount: 500,
      date: '2026-12-24',
      payment_method: 'نقداً',
      notes: 'محاولة ناجحة',
    }),
  );
  assert.equal(helper.getExpenses(user.id).length, 1);
  assert.equal(helper.getExpenses(user.id)[0].amount, 500);
});

test('flushPendingWrites drains all queued writes including writes added while waiting and rejects on earlier failure', async () => {
  const fake = createFakeSqliteDb();
  const { helper, user } = await seedStoreWithProductAndCustomer(fake);

  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let firstStarted = false;
  const originalRun = fake.db.run.bind(fake.db);
  fake.db.run = async (statement: string, values: unknown[] = [], transaction = true) => {
    if (!firstStarted && statement.includes('INSERT INTO app_records')) {
      firstStarted = true;
      await firstGate;
    }
    return originalRun(statement, values, transaction);
  };

  helper.insertExpense({ store_id: user.id, category: 'أولى', amount: 100, date: '2026-12-24', payment_method: 'نقداً' });
  let flushed = false;
  const flushPromise = helper.flushPendingWrites().then(() => {
    flushed = true;
  });

  // Queue a second write while the first write is still in flight.
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(flushed, false);
  helper.insertExpense({ store_id: user.id, category: 'ثانية', amount: 200, date: '2026-12-24', payment_method: 'نقداً' });
  releaseFirst();
  await flushPromise;

  assert.equal(flushed, true);
  assert.equal(helper.getExpenses(user.id).length, 2);
  assert.equal(helper.getWriteDurabilityStatus().isDurable, true);
});

test('simulated app close during uncommitted save leaves zero partial rows; reopening after confirmed commit preserves all data and outbox', async () => {
  const fake = createFakeSqliteDb();
  const { helper, user, product, customer } = await seedStoreWithProductAndCustomer(fake);
  const eventsBaseline = (await helper.getSyncOutboxEvents()).length;
  const seqBaseline = await helper.getCurrentDeviceSeq();

  // Simulate crash right before COMMIT during a critical sale
  fake.failOnce('COMMIT', 'APP_TERMINATED_BEFORE_COMMIT');
  await assert.rejects(
    () =>
      helper.runCriticalWrite(() =>
        helper.completeSale({
          store_id: user.id,
          customer_id: customer.id,
          total_amount: 2400,
          paid_amount: 0,
          remaining_amount: 2400,
          payment_type: 'آجل',
          items: [{ product_id: product.id, product_name: product.name, qty: 2, price: 1200 }],
        }),
      ),
    /APP_TERMINATED_BEFORE_COMMIT/,
  );

  // Reopen fresh instances against SQLite as if app restarted after crash
  const afterCrashStore = new NativeSqliteStore();
  await afterCrashStore.openWithDatabase(fake.db);
  const afterCrashHelper = new SQLiteDatabaseHelper({ nativeStore: afterCrashStore, isNativeOverride: true });
  await afterCrashHelper.initialize();

  assert.equal(afterCrashHelper.getSales(user.id).length, 0);
  assert.equal(afterCrashHelper.getProducts(user.id).find((p) => p.id === product.id)?.quantity, 20);
  assert.equal(afterCrashHelper.getCustomerById(user.id, customer.id)?.total_debt, 0);
  assert.equal((await afterCrashHelper.getSyncOutboxEvents()).length, eventsBaseline);
  assert.equal(await afterCrashHelper.getCurrentDeviceSeq(), seqBaseline);

  // Now commit the sale cleanly via runCriticalWrite and reopen again
  await afterCrashHelper.runCriticalWrite(() =>
    afterCrashHelper.completeSale({
      store_id: user.id,
      customer_id: customer.id,
      total_amount: 2400,
      paid_amount: 0,
      remaining_amount: 2400,
      payment_type: 'آجل',
      items: [{ product_id: product.id, product_name: product.name, qty: 2, price: 1200 }],
    }),
  );

  const afterCommitStore = new NativeSqliteStore();
  await afterCommitStore.openWithDatabase(fake.db);
  const afterCommitHelper = new SQLiteDatabaseHelper({ nativeStore: afterCommitStore, isNativeOverride: true });
  await afterCommitHelper.initialize();

  assert.equal(afterCommitHelper.getSales(user.id).length, 1);
  assert.equal(afterCommitHelper.getProducts(user.id).find((p) => p.id === product.id)?.quantity, 18);
  assert.equal(afterCommitHelper.getCustomerById(user.id, customer.id)?.total_debt, 2400);
  assert.ok((await afterCommitHelper.getSyncOutboxEvents()).length > eventsBaseline);
  assert.ok((await afterCommitHelper.getCurrentDeviceSeq()) > seqBaseline);
});

test('all critical operations roll back cleanly on SQLite failure including closeDrawerShift atomic preferences and report snapshot', async () => {
  const fake = createFakeSqliteDb();
  const { helper, user, product, customer } = await seedStoreWithProductAndCustomer(fake);

  // Seed one committed sale + open drawer shift
  const shift = await helper.runCriticalWrite(() => helper.openDrawerShift(user.id, 'أحمد', 500));
  const saleRes = await helper.runCriticalWrite(() =>
    helper.completeSale({
      store_id: user.id,
      customer_id: customer.id,
      total_amount: 2400,
      paid_amount: 1000,
      remaining_amount: 1400,
      payment_type: 'آجل',
      items: [{ product_id: product.id, product_name: product.name, qty: 2, price: 1200 }],
    }),
  );
  assert.equal(helper.getSharedPreferences().active_shift_id, shift.id);

  // 1) returnFromInvoice rollback
  fake.failOnce('COMMIT', 'SQLITE_IOERR: return');
  await assert.rejects(
    () =>
      helper.runCriticalWrite(() =>
        helper.returnFromInvoice({ store_id: user.id, sale_id: saleRes.sale.id, customer_id: customer.id, product_id: product.id, qty: 1 }),
      ),
    /return/,
  );
  assert.equal(helper.getReturns(user.id).length, 0);
  assert.equal(helper.getProducts(user.id).find((p) => p.id === product.id)?.quantity, 18);

  // 2) payCustomerDebt rollback
  fake.failOnce('COMMIT', 'SQLITE_IOERR: payment');
  await assert.rejects(
    () => helper.runCriticalWrite(() => helper.payCustomerDebt(user.id, customer.id, 500, { method: 'نقداً' })),
    /payment/,
  );
  assert.equal(helper.getCustomerById(user.id, customer.id)?.total_debt, 1400);

  // 3) insertExpense rollback
  fake.failOnce('COMMIT', 'SQLITE_IOERR: expense');
  await assert.rejects(
    () => helper.runCriticalWrite(() => helper.insertExpense({ store_id: user.id, category: 'كهرباء', amount: 300, date: '2026-12-24', payment_method: 'نقداً' })),
    /expense/,
  );
  assert.equal(helper.getExpenses(user.id).length, 0);

  // 4) updateProduct rollback
  fake.failOnce('COMMIT', 'SQLITE_IOERR: product');
  await assert.rejects(
    () => helper.runCriticalWrite(() => helper.updateProduct(user.id, product.id, { quantity: 99 })),
    /product/,
  );
  assert.equal(helper.getProducts(user.id).find((p) => p.id === product.id)?.quantity, 18);

  // 5) closeDrawerShift rollback MUST restore BOTH open shift status AND active_shift_id preference AND no close report
  fake.failOnce('COMMIT', 'SQLITE_IOERR: shift_close');
  await assert.rejects(
    () => helper.runCriticalWrite(() => helper.closeDrawerShift(user.id, 1500, 'أحمد')),
    /shift_close/,
  );
  assert.equal(helper.getActiveDrawerShift(user.id)?.id, shift.id);
  assert.equal(helper.getSharedPreferences().active_shift_id, shift.id);
  assert.equal(helper.getDrawerCloseReports(user.id).length, 0);

  // 6) closeDrawerShift success commits closed shift, report snapshot, AND deletes active_shift_id cleanly
  await helper.runCriticalWrite(() => helper.closeDrawerShift(user.id, 1500, 'أحمد'));
  assert.equal(helper.getActiveDrawerShift(user.id), null);
  assert.equal(helper.getSharedPreferences().active_shift_id, undefined);
  assert.equal(helper.getDrawerCloseReports(user.id).length, 1);

  const reopenedStore = new NativeSqliteStore();
  await reopenedStore.openWithDatabase(fake.db);
  const reopenedPrefs = await reopenedStore.loadPreferences<Record<string, unknown>>();
  assert.equal('active_shift_id' in (reopenedPrefs || {}), false);
});
