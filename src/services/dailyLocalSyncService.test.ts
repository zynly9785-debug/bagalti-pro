import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import {
  DAILY_SYNC_FOLDER,
  createDailyLocalSyncManager,
  getLocalDateKey,
  mergeSanitizedRestoreState,
  msUntilNextMidnight,
  validateBackupPayload,
  type DailyStorageAdapter,
} from './dailyLocalSyncService.ts';

class InMemoryDailyStorageAdapter implements DailyStorageAdapter {
  public folderCreated = false;
  public readonly files = new Map<string, string>();
  public writeCount = 0;

  async ensureFolder() {
    this.folderCreated = true;
    return {
      ready: true,
      permissionStatus: 'granted' as const,
      locationLabel: `مدير الملفات / Documents / ${DAILY_SYNC_FOLDER}`,
    };
  }

  async readText(relativePath: string): Promise<string | null> {
    return this.files.get(relativePath) ?? null;
  }

  async writeText(relativePath: string, content: string): Promise<void> {
    this.writeCount += 1;
    this.files.set(relativePath, content);
  }
}

function makeBaseState(overrides: Partial<DatabaseState> = {}): DatabaseState {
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
    ...overrides,
  };
}

test('auto-creates folder بقالتي برو and today YYYY-MM-DD file on first launch', async () => {
  const storage = new InMemoryDailyStorageAdapter();
  const now = new Date(2026, 11, 17, 9, 15, 0);
  const initialState = makeBaseState();

  const manager = createDailyLocalSyncManager({
    storage,
    now: () => now,
    getState: () => initialState,
  });

  const status = await manager.initialize(initialState);
  assert.equal(storage.folderCreated, true);
  assert.equal(status.folderName, 'بقالتي برو');
  assert.equal(status.folderReady, true);
  assert.equal(status.activeDate, '2026-12-17');
  assert.equal(status.activeFileName, '2026-12-17.json');
  assert.equal(status.activeFileStatus, 'open');

  const dayDoc = await manager.readDailyFile('2026-12-17');
  assert.ok(dayDoc);
  assert.equal(dayDoc.folder, 'بقالتي برو');
  assert.equal(dayDoc.status, 'open');
  assert.equal(dayDoc.date, '2026-12-17');
  assert.equal(dayDoc.operations.length, 0);
});

test('syncs operations immediately upon occurrence and deduplicates re-syncs', async () => {
  const storage = new InMemoryDailyStorageAdapter();
  let clock = new Date(2026, 11, 17, 14, 20, 10);
  let state = makeBaseState();

  const manager = createDailyLocalSyncManager({
    storage,
    now: () => clock,
    getState: () => state,
  });

  await manager.initialize(state);

  const stateAfterSale = makeBaseState({
    sales: [
      {
        id: 101,
        store_id: 1,
        customer_id: null,
        total_amount: 4500,
        paid_amount: 4500,
        remaining_amount: 0,
        payment_type: 'نقداً',
        created_at: clock.toISOString(),
      },
    ],
    expenses: [
      {
        id: 55,
        store_id: 1,
        category: 'مرافق',
        amount: 1200,
        date: '2026-12-17',
        payment_method: 'نقداً',
        notes: 'كهرباء المحل',
        created_at: clock.toISOString(),
      },
    ],
  });

  const status1 = await manager.syncDatabaseChange(state, stateAfterSale, clock);
  assert.equal(status1.operationCountToday, 2);

  // Re-syncing identical transition must not duplicate operations
  const writesBeforeResync = storage.writeCount;
  const statusResync = await manager.syncDatabaseChange(state, stateAfterSale, clock);
  assert.equal(statusResync.operationCountToday, 2);
  assert.equal(storage.writeCount, writesBeforeResync);

  // Advancing clock for a new distinct product stock update appends strictly the new change
  clock = new Date(2026, 11, 17, 16, 45, 0);
  state = stateAfterSale;
  const stateAfterStockUpdate = makeBaseState({
    ...state,
    products: [
      {
        id: 9,
        store_id: 1,
        name: 'حليب المراعي',
        barcode: '6281007001',
        unit_type: 'قطعة',
        cost_price: 500,
        sale_price: 650,
        quantity: 24,
        min_stock: 5,
        is_active: 1,
      },
    ],
  });

  const status2 = await manager.syncDatabaseChange(state, stateAfterStockUpdate, clock);
  assert.equal(status2.operationCountToday, 3);

  const doc = await manager.readDailyFile('2026-12-17');
  assert.ok(doc);
  assert.equal(doc.operations.length, 3);
  assert.equal(doc.operations[0].entity, 'sale');
  assert.equal(doc.operations[1].entity, 'expense');
  assert.equal(doc.operations[2].entity, 'product');
  assert.equal(doc.operations[2].localTime, '16:45:00');
});

test('rolls over at 12:00 midnight, seals previous file, and writes post-midnight ops to new day file', async () => {
  const storage = new InMemoryDailyStorageAdapter();
  let clock = new Date(2026, 11, 17, 23, 58, 0);
  let state = makeBaseState();

  const manager = createDailyLocalSyncManager({
    storage,
    now: () => clock,
    getState: () => state,
  });

  await manager.initialize(state);

  const dec17State = makeBaseState({
    sales: [
      {
        id: 201,
        store_id: 1,
        customer_id: null,
        total_amount: 1500,
        paid_amount: 1500,
        remaining_amount: 0,
        payment_type: 'نقداً',
        created_at: clock.toISOString(),
      },
    ],
  });
  await manager.syncDatabaseChange(state, dec17State, clock);
  state = dec17State;

  // Cross 12:00 AM midnight to 2026-12-18 00:00:05
  clock = new Date(2026, 11, 18, 0, 0, 5);
  const dec18State = makeBaseState({
    ...state,
    sales: [
      ...state.sales,
      {
        id: 202,
        store_id: 1,
        customer_id: null,
        total_amount: 3200,
        paid_amount: 3200,
        remaining_amount: 0,
        payment_type: 'نقداً',
        created_at: clock.toISOString(),
      },
    ],
  });

  // Even when a write happens right after midnight (without clicking anything)
  const rolloverStatus = await manager.syncDatabaseChange(state, dec18State, clock);
  assert.equal(rolloverStatus.activeDate, '2026-12-18');
  assert.equal(rolloverStatus.activeFileName, '2026-12-18.json');
  assert.equal(rolloverStatus.lastClosedFile, '2026-12-17.json');
  assert.equal(rolloverStatus.operationCountToday, 1);

  const closedDec17 = await manager.readDailyFile('2026-12-17');
  assert.ok(closedDec17);
  assert.equal(closedDec17.status, 'closed');
  assert.ok(closedDec17.closedAt);
  assert.equal(closedDec17.operations.length, 1);
  assert.equal(closedDec17.operations[0].recordId, '201');

  const openedDec18 = await manager.readDailyFile('2026-12-18');
  assert.ok(openedDec18);
  assert.equal(openedDec18.status, 'open');
  assert.equal(openedDec18.previousDayFile, '2026-12-17.json');
  assert.equal(openedDec18.operations.length, 1);
  assert.equal(openedDec18.operations[0].recordId, '202');
});

test('handles app reopened after midnight (was closed overnight) via checkMidnightRollover & startup initialize', async () => {
  const storage = new InMemoryDailyStorageAdapter();
  let clock = new Date(2026, 11, 17, 21, 0, 0);
  const stateDay1 = makeBaseState({
    customers: [
      {
        id: 1,
        store_id: 1,
        name: 'أحمد علي',
        phone: '777123456',
        total_debt: 2000,
      },
    ],
  });

  // Session 1: before midnight
  const session1 = createDailyLocalSyncManager({
    storage,
    now: () => clock,
    getState: () => stateDay1,
  });
  await session1.initialize(makeBaseState());
  await session1.syncDatabaseChange(makeBaseState(), stateDay1, clock);

  // App was closed overnight and reopened at 07:30 AM next day
  clock = new Date(2026, 11, 18, 7, 30, 0);
  const session2 = createDailyLocalSyncManager({
    storage,
    now: () => clock,
    getState: () => stateDay1,
  });
  const startupStatus = await session2.initialize(stateDay1);
  assert.equal(startupStatus.activeDate, '2026-12-18');
  assert.equal(startupStatus.lastClosedFile, '2026-12-17.json');

  const dec17Doc = await session2.readDailyFile('2026-12-17');
  assert.equal(dec17Doc?.status, 'closed');
  assert.equal(dec17Doc?.operations.length, 1);

  const dec18Doc = await session2.readDailyFile('2026-12-18');
  assert.equal(dec18Doc?.status, 'open');
  assert.equal(dec18Doc?.previousDayFile, '2026-12-17.json');
  assert.equal(dec18Doc?.operations.length, 0);
});

test('never leaks password or pin_code into synced daily files & computes accurate midnight wait', async () => {
  const storage = new InMemoryDailyStorageAdapter();
  const clock = new Date(2026, 11, 17, 23, 59, 50);
  assert.equal(getLocalDateKey(clock), '2026-12-17');
  assert.equal(msUntilNextMidnight(clock), 10050);

  const stateWithUser = makeBaseState({
    users: [
      {
        id: 1,
        store_name: 'بقالة الأمل',
        owner_name: 'خالد صالح',
        phone: '777000111',
        password: 'SUPER_SECRET_PASSWORD_99',
        governorate: 'صنعاء',
        district: 'السبعين',
        neighborhood: 'حدة',
        pin_code: '9876',
        subscription_end: Date.now() + 86400000,
        role: 'merchant',
        status: 'active',
      },
    ],
  });

  const manager = createDailyLocalSyncManager({
    storage,
    now: () => clock,
    getState: () => stateWithUser,
  });

  await manager.initialize(makeBaseState());
  await manager.syncDatabaseChange(makeBaseState(), stateWithUser, clock);

  const rawJson = storage.files.get('2026-12-17.json') || '';
  assert.equal(rawJson.includes('SUPER_SECRET_PASSWORD_99'), false);
  assert.equal(rawJson.includes('9876'), false);
  assert.equal(rawJson.includes('بقالة الأمل'), true);
});

test('lists daily files, validates schema, creates pre-restore safety backup, protects credentials, and rolls back atomically on failure', async () => {
  const storage = new InMemoryDailyStorageAdapter();
  const clock = new Date(2026, 11, 18, 12, 0, 0);
  const initialState = makeBaseState({
    users: [{
      id: 1, store_name: 'متجر الأصل', owner_name: 'علي أحمد', phone: '770123456',
      password: 'OLD_PASSWORD', governorate: '', district: '', neighborhood: '',
      pin_code: '4321', subscription_start: 1700000000000, subscription_end: 1900000000000,
      role: 'merchant', status: 'active',
    }],
    products: [{ id: 1, store_id: 1, name: 'أرز 5 كيلو', barcode: '111', unit_type: 'قطعة', cost_price: 1000, sale_price: 1200, quantity: 10, min_stock: 2, is_active: 1 }],
  });

  const manager = createDailyLocalSyncManager({ storage, now: () => clock, getState: () => initialState });
  await manager.initialize(initialState);

  const files = await manager.listDailyFiles();
  assert.equal(files.length, 1);
  assert.equal(files[0].fileName, '2026-12-18.json');
  assert.equal(files[0].productsCount, 1);
  assert.ok(files[0].sizeBytes > 0);

  // Reject corrupt backup payload
  assert.equal(validateBackupPayload({ broken: true }).valid, false);
  assert.equal(validateBackupPayload(null).valid, false);

  // Credential protection: imported plaintext password/pin MUST NOT overwrite local auth fields
  const forged = makeBaseState({
    users: [{
      id: 1, store_name: 'متجر الأصل', owner_name: 'علي أحمد', phone: '770123456',
      password: 'FORGED_PASSWORD', governorate: '', district: '', neighborhood: '',
      pin_code: '9999', subscription_start: 9999999999999, subscription_end: 1900000000000,
      role: 'merchant', status: 'active',
    }],
  });
  const merged = mergeSanitizedRestoreState(initialState, forged);
  assert.equal(merged.users[0].password, '');
  assert.equal(merged.users[0].pin_code, '4321');
  assert.equal(merged.users[0].subscription_start, 1700000000000);

  // Atomic rollback if applyState fails mid-restore
  let appliedState = initialState;
  let calls = 0;
  await assert.rejects(() =>
    manager.restoreFromDailyFile('2026-12-18', initialState, (next) => {
      calls += 1;
      if (calls === 1) throw new Error('simulated disk error');
      appliedState = next;
    }),
  /simulated disk error/);
  assert.ok(storage.files.has('__pre_restore_safety__.json'));
  assert.equal(appliedState.products.length, 1);

  // Successful restore succeeds and returns counts
  const result = await manager.restoreFromDailyFile('2026-12-18', makeBaseState(), (next) => {
    appliedState = next;
  });
  assert.equal(result.restoredDate, '2026-12-18');
  assert.equal(result.counts.products, 1);
  assert.equal(appliedState.products[0].name, 'أرز 5 كيلو');
});
