import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSha256Hex,
  createIntegrityBackupEnvelope,
  executeSafeRestore,
  verifyBackupIntegrity,
  verifyPostRestoreState,
  canonicalizeForChecksum,
} from './backupIntegrity.ts';
import { mergeSanitizedRestoreState, validateBackupPayload } from './dailyLocalSyncService.ts';
import { NativeSqliteStore, type SqliteDatabaseLike } from '../db/NativeSqliteStore.ts';
import { SQLiteDatabaseHelper, type DatabaseState } from '../db/sqlite-simulation.ts';

function makeValidState(storeId = 1): DatabaseState {
  return {
    users: [
      {
        id: storeId,
        store_name: `بقالة ${storeId}`,
        owner_name: 'محمد أحمد علي سالم',
        phone: `77100000${storeId}`,
        password: '',
        pin_code: '1234',
        governorate: 'صنعاء',
        district: 'التحرير',
        neighborhood: 'الروضة',
        role: 'merchant',
        status: 'active',
        subscription_start: 1700000000000,
        subscription_end: 1900000000000,
        created_at: '2026-12-01T08:00:00.000Z',
      },
    ],
    products: [
      {
        id: 10,
        store_id: storeId,
        name: 'أرز بسمتي',
        barcode: '101010',
        unit_type: 'قطعة',
        cost_price: 1000,
        sale_price: 1200,
        quantity: 15,
        min_stock: 2,
        is_active: 1,
      },
    ],
    customers: [
      {
        id: 20,
        store_id: storeId,
        name: 'خالد سعيد',
        phone: '775551122',
        total_debt: 700,
      },
    ],
    sales: [
      {
        id: 30,
        store_id: storeId,
        customer_id: 20,
        total_amount: 2400,
        paid_amount: 1200,
        remaining_amount: 1200,
        payment_type: 'آجل',
        created_at: '2026-12-20 10:30:00',
      },
    ],
    sale_items: [
      {
        id: 40,
        sale_id: 30,
        product_id: 10,
        qty: 2,
        price: 1200,
      },
    ],
    returns: [
      {
        id: 50,
        store_id: storeId,
        sale_id: 30,
        customer_id: 20,
        product_id: 10,
        qty: 0.25,
        amount: 300,
        type: 'invoice',
        created_at: '2026-12-20 12:00:00',
      },
    ],
    subscription_packages: [],
    parked_sales: [],
    expenses: [
      {
        id: 60,
        store_id: storeId,
        category: 'كهرباء',
        amount: 500,
        date: '2026-12-20',
        payment_method: 'نقداً',
        notes: 'فاتورة',
        created_at: '2026-12-20 09:00:00',
      },
    ],
    customer_payments: [
      {
        id: 70,
        store_id: storeId,
        customer_id: 20,
        amount: 500,
        method: 'نقداً',
        receipt_number: 'R-70',
        created_at: '2026-12-21 11:00:00',
      },
    ],
    customer_ledger: [
      {
        id: 80,
        store_id: storeId,
        customer_id: 20,
        date: '2026-12-21',
        kind: 'payment',
        reference: 'R-70',
        description: 'سداد جزء من الدين',
        debit: 0,
        credit: 500,
      },
    ],
    customer_payment_plans: [],
    customer_communications: [],
    customer_merge_records: [],
    drawer_shifts: [
      {
        id: 90,
        store_id: storeId,
        operator_name: 'محمد',
        opening_amount: 1000,
        opening_at: '2026-12-20T08:00:00.000Z',
        closing_amount: 2200,
        closing_at: '2026-12-20T22:00:00.000Z',
        status: 'closed',
      },
    ],
    quick_products: [{ store_id: storeId, product_id: 10 }],
    share_outbox: [],
    store_notifications: [],
    drawer_close_reports: [
      {
        id: 100,
        store_id: storeId,
        shift_id: 90,
        operator_name: 'محمد',
        closed_by: 'محمد',
        opening_at: '2026-12-20T08:00:00.000Z',
        closing_at: '2026-12-20T22:00:00.000Z',
        opening_amount: 1000,
        closing_amount: 2200,
        expected_cash: 2200,
        cash_variance: 0,
        total_sales_volume: 2400,
        total_cash_sales: 1200,
        total_credit_sales: 1200,
        total_network_sales: 0,
        cash_payments: 500,
        total_returns_amount: 300,
        total_expenses_amount: 500,
        sales_count: 1,
        returns_count: 1,
        expenses_count: 1,
        payments_count: 1,
        report_text: 'تقرير إغلاق',
        is_immutable: true,
      },
    ],
    sync_tombstones: [],
  };
}

function createFakeTransactionalSqlite() {
  let records = new Map<string, { entity: string; store_id: number; record_id: string; payload_json: string }>();
  let metadata = new Map<string, string>();
  let preferences = new Map<string, string>();
  let txBackup: {
    records: typeof records;
    metadata: typeof metadata;
    preferences: typeof preferences;
  } | null = null;
  let inTx = false;
  let failNextCommit: string | null = null;

  const key = (e: string, s: number, r: string) => `${e}\0${s}\0${r}`;

  const db: SqliteDatabaseLike = {
    async execute() {},
    async beginTransaction() {
      if (inTx) throw new Error('nested tx');
      inTx = true;
      txBackup = {
        records: new Map(records),
        metadata: new Map(metadata),
        preferences: new Map(preferences),
      };
    },
    async commitTransaction() {
      if (failNextCommit) {
        const msg = failNextCommit;
        failNextCommit = null;
        throw new Error(msg);
      }
      inTx = false;
      txBackup = null;
    },
    async rollbackTransaction() {
      if (txBackup) {
        records = txBackup.records;
        metadata = txBackup.metadata;
        preferences = txBackup.preferences;
      }
      txBackup = null;
      inTx = false;
    },
    async query(sql: string, values: unknown[] = []) {
      if (sql.includes("key = 'state_schema_version'")) {
        const v = metadata.get('state_schema_version');
        return { values: v ? [{ value: v }] : [] };
      }
      if (sql.includes('FROM app_metadata WHERE key = ?')) {
        const v = metadata.get(String(values[0]));
        return { values: v ? [{ value: v }] : [] };
      }
      if (sql.includes('MAX(device_seq)')) {
        return { values: [{ max_seq: 0 }] };
      }
      if (sql.includes('FROM app_records')) {
        return { values: Array.from(records.values()) };
      }
      if (sql.includes('FROM app_preferences')) {
        return { values: Array.from(preferences.entries()).map(([k, v]) => ({ key: k, value_json: v })) };
      }
      return { values: [] };
    },
    async run(sql: string, values: unknown[] = []) {
      if (sql.startsWith('DELETE FROM app_records;')) {
        records.clear();
        return;
      }
      if (sql.startsWith('DELETE FROM app_records WHERE')) {
        records.delete(key(String(values[0]), Number(values[1]), String(values[2])));
        return;
      }
      if (sql.startsWith('INSERT INTO app_records')) {
        records.set(key(String(values[0]), Number(values[1]), String(values[2])), {
          entity: String(values[0]),
          store_id: Number(values[1]),
          record_id: String(values[2]),
          payload_json: String(values[3]),
        });
        return;
      }
      if (sql.includes('INSERT INTO app_metadata')) {
        if (!sql.includes('DO NOTHING') || !metadata.has(String(values[0]))) {
          metadata.set(String(values[0]), String(values[1]));
        }
        return;
      }
      if (sql.startsWith('DELETE FROM app_preferences')) {
        preferences.delete(String(values[0]));
        return;
      }
      if (sql.includes('INSERT INTO app_preferences')) {
        preferences.set(String(values[0]), String(values[1]));
        return;
      }
    },
  };

  return {
    db,
    failNextCommitWith: (message: string) => {
      failNextCommit = message;
    },
  };
}

test('valid v2 backup envelope passes full integrity verification including SHA-256 and strips user secrets', async () => {
  const envelope = await createIntegrityBackupEnvelope({
    state: makeValidState(1),
    store_id: 1,
    user_id: 1,
    device_id: 'dev-android-001',
    createdAt: '2026-12-24T10:00:00.000Z',
  });

  assert.equal(envelope.schemaVersion, 2);
  assert.equal(envelope.data.users[0].pin_code, '');
  assert.equal(envelope.data.users[0].password, '');

  const report = await verifyBackupIntegrity(envelope, {
    expectedStoreId: 1,
    requireMetadata: true,
    requireSha256: true,
    allowLegacyWithoutSchemaVersion: false,
  });

  assert.equal(report.valid, true);
  assert.equal(report.sha256Verified, true);
  assert.equal(report.sha256Computed, envelope.sha256);
  assert.equal(report.counts?.products, 1);
  assert.equal(report.balances?.totalSalesAmount, 2400);
  assert.equal(report.balances?.totalCustomerDebt, 700);
  assert.equal(report.errors.length, 0);
});

test('corrupt backup, missing tables, invalid numbers, invalid dates, and unsupported schemaVersion are rejected', async () => {
  assert.equal((await verifyBackupIntegrity(null)).valid, false);
  assert.equal((await verifyBackupIntegrity('not-an-object')).valid, false);
  assert.equal((await verifyBackupIntegrity({ schemaVersion: 99, data: makeValidState(1) })).valid, false);

  const missingProducts = makeValidState(1) as unknown as Record<string, unknown>;
  delete missingProducts.products;
  const missRes = validateBackupPayload(missingProducts);
  assert.equal(missRes.valid, false);
  assert.ok(missRes.error?.includes('products'));

  const badNumber = makeValidState(1);
  badNumber.products[0].sale_price = -50;
  const numRes = await verifyBackupIntegrity(badNumber);
  assert.equal(numRes.valid, false);
  assert.ok(numRes.errors.some((e) => e.includes('سالبة')));

  const nanNumber = makeValidState(1);
  nanNumber.customers[0].total_debt = Number.NaN;
  const nanRes = await verifyBackupIntegrity(nanNumber);
  assert.equal(nanRes.valid, false);
  assert.ok(nanRes.errors.some((e) => e.includes('غير صالحة')));

  const badDate = makeValidState(1);
  badDate.sales[0].created_at = 'not-a-valid-date';
  const dateRes = await verifyBackupIntegrity(badDate);
  assert.equal(dateRes.valid, false);
  assert.ok(dateRes.errors.some((e) => e.includes('تاريخ غير صالح')));

  // v2 envelope missing device_id/user_id must fail
  const missingMeta = await createIntegrityBackupEnvelope({
    state: makeValidState(1),
    store_id: 1,
    user_id: 1,
    device_id: 'dev-1',
  });
  (missingMeta as unknown as Record<string, unknown>).device_id = '';
  const metaRes = await verifyBackupIntegrity(missingMeta);
  assert.equal(metaRes.valid, false);
  assert.ok(metaRes.errors.some((e) => e.includes('device_id')));
});

test('SHA-256 mismatch is detected and rejected even when structure and relations remain valid', async () => {
  const envelope = await createIntegrityBackupEnvelope({
    state: makeValidState(1),
    store_id: 1,
    user_id: 1,
    device_id: 'dev-1',
  });

  // Tamper product sale_price after computing SHA-256
  envelope.data.products[0].sale_price = 9999;

  const report = await verifyBackupIntegrity(envelope, { expectedStoreId: 1 });
  assert.equal(report.valid, false);
  assert.equal(report.sha256Verified, false);
  assert.ok(report.error?.includes('SHA-256'));

  // Key order changes should NOT cause false mismatch (canonical hashing)
  const clean = makeValidState(1);
  const hashA = await computeSha256Hex(canonicalizeForChecksum({ a: 1, b: { x: 2, y: 3 } }));
  const hashB = await computeSha256Hex(canonicalizeForChecksum({ b: { y: 3, x: 2 }, a: 1 }));
  assert.equal(hashA, hashB);
  assert.ok(clean.products.length === 1);
});

test('duplicate record IDs are detected and rejected across entities', async () => {
  const dupProduct = makeValidState(1);
  dupProduct.products.push({ ...dupProduct.products[0], name: 'مكرر' });
  const prodRes = await verifyBackupIntegrity(dupProduct);
  assert.equal(prodRes.valid, false);
  assert.ok(prodRes.errors.some((e) => e.includes('معرّف مكرر') && e.includes('products')));

  const dupQuick = makeValidState(1);
  dupQuick.quick_products!.push({ store_id: 1, product_id: 10 });
  const quickRes = await verifyBackupIntegrity(dupQuick);
  assert.equal(quickRes.valid, false);
  assert.ok(quickRes.errors.some((e) => e.includes('معرّف مكرر') && e.includes('quick_products')));
});

test('broken relationships between sales, items, customers, payments, ledger, returns, quick_products, and shifts are rejected', async () => {
  const badItem = makeValidState(1);
  badItem.sale_items[0].sale_id = 9999;
  assert.equal((await verifyBackupIntegrity(badItem)).valid, false);

  const badSaleCustomer = makeValidState(1);
  badSaleCustomer.sales[0].customer_id = 9999;
  assert.equal((await verifyBackupIntegrity(badSaleCustomer)).valid, false);

  const badPayment = makeValidState(1);
  badPayment.customer_payments![0].customer_id = 9999;
  assert.equal((await verifyBackupIntegrity(badPayment)).valid, false);

  const badLedger = makeValidState(1);
  badLedger.customer_ledger![0].customer_id = 9999;
  assert.equal((await verifyBackupIntegrity(badLedger)).valid, false);

  const badReturn = makeValidState(1);
  badReturn.returns[0].sale_id = 9999;
  assert.equal((await verifyBackupIntegrity(badReturn)).valid, false);

  const badQuick = makeValidState(1);
  badQuick.quick_products![0].product_id = 9999;
  assert.equal((await verifyBackupIntegrity(badQuick)).valid, false);

  const badReportShift = makeValidState(1);
  badReportShift.drawer_close_reports![0].shift_id = 9999;
  assert.equal((await verifyBackupIntegrity(badReportShift)).valid, false);
});

test('cross-store backups and mixed-store records are strictly rejected', async () => {
  const store2Envelope = await createIntegrityBackupEnvelope({
    state: makeValidState(2),
    store_id: 2,
    user_id: 2,
    device_id: 'dev-store-2',
  });

  const mismatchHeader = await verifyBackupIntegrity(store2Envelope, { expectedStoreId: 1 });
  assert.equal(mismatchHeader.valid, false);
  assert.ok(mismatchHeader.errors.some((e) => e.includes('متجراً آخر')));

  // Foreign store_id smuggled inside an otherwise valid store_id=1 backup
  const mixed = makeValidState(1);
  mixed.expenses!.push({
    id: 999,
    store_id: 2,
    category: 'مسروق',
    amount: 100,
    date: '2026-12-20',
    payment_method: 'نقداً',
    created_at: '2026-12-20 12:00:00',
  });
  const mixedEnvelope = await createIntegrityBackupEnvelope({
    state: mixed,
    store_id: 1,
    user_id: 1,
    device_id: 'dev-1',
  });
  const mixedRes = await verifyBackupIntegrity(mixedEnvelope, { expectedStoreId: 1 });
  assert.equal(mixedRes.valid, false);
  assert.ok(mixedRes.errors.some((e) => e.includes('متجراً آخر') || e.includes('متجراً مختلفاً')));
});

test('valid legacy backup without schemaVersion or SHA-256 restores cleanly while preserving local credentials', async () => {
  const legacyPayload = {
    app: 'بقالتي برو',
    data: makeValidState(1),
  };

  const currentLocal = makeValidState(1);
  currentLocal.users[0].pin_code = '5588';
  currentLocal.products[0].name = 'بيانات حالية';

  let activeState = currentLocal;
  let safetySaved = false;

  const result = await executeSafeRestore({
    rawPayload: legacyPayload,
    expectedStoreId: 1,
    getCurrentState: () => activeState,
    mergeState: mergeSanitizedRestoreState,
    saveSafetySnapshot: async () => {
      safetySaved = true;
      return '__pre_restore_safety__.json';
    },
    applyAtomicRestore: async (next) => {
      activeState = next;
    },
  });

  assert.equal(safetySaved, true);
  assert.equal(result.report.valid, true);
  assert.ok(result.report.warnings.length > 0);
  assert.equal(activeState.products[0].name, 'أرز بسمتي');
  assert.equal(activeState.users[0].pin_code, '5588');
  assert.equal(activeState.users[0].password, '');
});

test('invalid backup never touches current data, safety snapshot, or pause locks', async () => {
  const currentState = makeValidState(1);
  let safetyCalled = false;
  let applyCalled = false;
  let pauseCalled = false;

  const tampered = await createIntegrityBackupEnvelope({
    state: makeValidState(1),
    store_id: 1,
    user_id: 1,
    device_id: 'dev-1',
  });
  tampered.data.products[0].name = 'تم العبث به';

  await assert.rejects(
    () =>
      executeSafeRestore({
        rawPayload: tampered,
        expectedStoreId: 1,
        getCurrentState: () => currentState,
        mergeState: mergeSanitizedRestoreState,
        saveSafetySnapshot: async () => {
          safetyCalled = true;
          return 'safety.json';
        },
        applyAtomicRestore: async () => {
          applyCalled = true;
        },
        setWritesPaused: () => {
          pauseCalled = true;
        },
        setSyncPaused: () => {
          pauseCalled = true;
        },
      }),
    /SHA-256/,
  );

  assert.equal(safetyCalled, false);
  assert.equal(applyCalled, false);
  assert.equal(pauseCalled, false);
  assert.equal(currentState.products[0].name, 'أرز بسمتي');
});

test('safe restore pauses writes and sync, rolls back fully inside SQLite on commit failure, and rejects post-restore balance drift', async () => {
  const fake = createFakeTransactionalSqlite();
  const nativeStore = new NativeSqliteStore();
  await nativeStore.openWithDatabase(fake.db);
  const helper = new SQLiteDatabaseHelper({ nativeStore, isNativeOverride: true });
  await helper.initialize();

  const initial = makeValidState(1);
  initial.products[0].name = 'المخزون الحالي';
  await helper.replaceStateAtomic(initial);

  const incoming = await createIntegrityBackupEnvelope({
    state: makeValidState(1),
    store_id: 1,
    user_id: 1,
    device_id: 'dev-1',
  });

  const pauseHistory: string[] = [];
  let syncPausedState = false;
  let safetyCapturedName = '';

  // 1) Simulate SQLite COMMIT failure during restore -> full rollback + locks released
  fake.failNextCommitWith('SQLITE_FULL: restore failed');
  await assert.rejects(
    () =>
      executeSafeRestore({
        rawPayload: incoming,
        expectedStoreId: 1,
        getCurrentState: () => helper.getRawState(),
        mergeState: mergeSanitizedRestoreState,
        saveSafetySnapshot: async (snap) => {
          safetyCapturedName = snap.products[0].name;
          // Writes must be paused before safety snapshot and apply!
          assert.equal(helper.isWritesPausedForRestore(), true);
          assert.equal(syncPausedState, true);
          assert.throws(() =>
            helper.insertExpense({ store_id: 1, category: 'متداخل', amount: 10, date: '2026-12-24', payment_method: 'نقداً' }),
          /متوقفة مؤقتاً/);
          return '__pre_restore_safety__.json';
        },
        applyAtomicRestore: (next) => helper.replaceStateAtomic(next),
        rollbackAtomicRestore: (prev) => helper.replaceStateAtomic(prev),
        setWritesPaused: (p) => {
          pauseHistory.push(`writes:${p}`);
          helper.setWritesPausedForRestore(p);
        },
        setSyncPaused: (p) => {
          pauseHistory.push(`sync:${p}`);
          syncPausedState = p;
        },
      }),
    /SQLITE_FULL/,
  );

  assert.equal(safetyCapturedName, 'المخزون الحالي');
  assert.equal(helper.isWritesPausedForRestore(), false);
  assert.equal(syncPausedState, false);
  assert.equal(helper.getProducts(1)[0].name, 'المخزون الحالي');
  assert.deepEqual(pauseHistory, ['sync:true', 'writes:true', 'writes:false', 'sync:false']);

  // Verify database after simulated reopen is still intact
  const reopenedStore = new NativeSqliteStore();
  await reopenedStore.openWithDatabase(fake.db);
  const reopenedHelper = new SQLiteDatabaseHelper({ nativeStore: reopenedStore, isNativeOverride: true });
  await reopenedHelper.initialize();
  assert.equal(reopenedHelper.getProducts(1)[0].name, 'المخزون الحالي');

  // 2) Simulate post-restore balance drift -> rejected and rolled back cleanly
  await assert.rejects(
    () =>
      executeSafeRestore({
        rawPayload: incoming,
        expectedStoreId: 1,
        getCurrentState: () => helper.getRawState(),
        mergeState: (curr, cand) => {
          const corrupted = mergeSanitizedRestoreState(curr, cand);
          corrupted.customers[0].total_debt = 999999; // corrupt balance after validation
          return corrupted;
        },
        saveSafetySnapshot: async () => '__pre_restore_safety__.json',
        applyAtomicRestore: (next) => helper.replaceStateAtomic(next),
        rollbackAtomicRestore: (prev) => helper.replaceStateAtomic(prev),
        setWritesPaused: (p) => helper.setWritesPausedForRestore(p),
      }),
    /اختلاف الرصيد بعد الاستعادة/,
  );
  assert.equal(helper.getProducts(1)[0].name, 'المخزون الحالي');
  assert.equal(helper.isWritesPausedForRestore(), false);

  // 3) Clean restore succeeds and passes post-restore verification
  const success = await executeSafeRestore({
    rawPayload: incoming,
    expectedStoreId: 1,
    getCurrentState: () => helper.getRawState(),
    mergeState: mergeSanitizedRestoreState,
    saveSafetySnapshot: async () => '__pre_restore_safety__.json',
    applyAtomicRestore: (next) => helper.replaceStateAtomic(next),
    rollbackAtomicRestore: (prev) => helper.replaceStateAtomic(prev),
    setWritesPaused: (p) => helper.setWritesPausedForRestore(p),
  });
  assert.equal(success.counts.products, 1);
  assert.equal(helper.getProducts(1)[0].name, 'أرز بسمتي');
  assert.equal(verifyPostRestoreState(helper.getRawState(), success.report, 1).valid, true);
});
