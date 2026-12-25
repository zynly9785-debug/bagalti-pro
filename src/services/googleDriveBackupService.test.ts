/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SyncOutboxEvent } from '../db/NativeSqliteStore.ts';
import type { SharedPreferences } from '../types/index.ts';
import {
  createGoogleDriveBackupService,
  enumerateMissingDateKeys,
  verifyDriveEnvelopeIntegrity,
} from './googleDriveBackupService.ts';
import {
  applyConflictResolution,
  mergeDriveSnapshotsSafely,
} from './googleDriveMergeEngine.ts';
import type {
  GoogleDriveBackupPluginInterface,
  NativeDriveFileInfo,
} from './googleDrivePlugin.ts';

function makeStoreState(overrides?: Partial<DatabaseState>): DatabaseState {
  return {
    users: [
      {
        id: 1,
        store_name: 'بقالة النجاح',
        owner_name: 'أحمد التاجر علي سالم',
        phone: '777111222',
        password: 'super-secret-password',
        pin_code: '1234',
        governorate: 'صنعاء',
        district: 'التحرير',
        neighborhood: 'الروضة',
        role: 'merchant',
        status: 'active',
        subscription_start: Date.parse('2026-01-01T00:00:00Z'),
        subscription_end: Date.parse('2027-01-01T00:00:00Z'),
        created_at: '2026-12-01T08:00:00.000Z',
      },
    ],
    products: [
      {
        id: 10,
        sync_id: 'prod-rice-1',
        store_id: 1,
        name: 'أرز بسمتي 5 كيلو',
        barcode: '6281000001',
        unit_type: 'قطعة',
        cost_price: 4000,
        sale_price: 5000,
        quantity: 20,
        min_stock: 5,
        is_active: 1,
      },
    ],
    customers: [
      {
        id: 20,
        sync_id: 'cust-ali-1',
        store_id: 1,
        name: 'علي محمد',
        phone: '771000222',
        total_debt: 2500,
      },
    ],
    sales: [
      {
        id: 100,
        sync_id: 'sale-100',
        store_id: 1,
        customer_id: 20,
        total_amount: 5000,
        paid_amount: 2500,
        remaining_amount: 2500,
        payment_type: 'آجل',
        created_at: '2026-12-10 08:00:00',
      },
    ],
    sale_items: [
      {
        id: 1001,
        sale_id: 100,
        product_id: 10,
        qty: 1,
        price: 5000,
      },
    ],
    returns: [],
    subscription_packages: [],
    parked_sales: [],
    expenses: [
      {
        id: 50,
        sync_id: 'exp-50',
        store_id: 1,
        category: 'فواتير',
        amount: 1200,
        date: '2026-12-15',
        payment_method: 'نقداً',
        notes: 'كهرباء',
        created_at: '2026-12-15 12:00:00',
      },
    ],
    customer_payments: [
      {
        id: 60,
        sync_id: 'pay-60',
        store_id: 1,
        customer_id: 20,
        amount: 2500,
        method: 'نقداً',
        receipt_number: 'R-60',
        created_at: '2026-12-18 11:00:00',
      },
    ],
    customer_ledger: [],
    drawer_shifts: [],
    drawer_close_reports: [],
    ...overrides,
  };
}

function makeFakeDrivePlugin() {
  const files = new Map<string, { meta: NativeDriveFileInfo; content: string }>();
  const foldersCalled: Array<{ rootName: string; backupsName: string; storeKey: string }> = [];
  let failNextUpload = false;
  let corruptVerifyOnce = false;
  let seq = 1;

  const plugin: GoogleDriveBackupPluginInterface = {
    getStatus: async () => ({
      available: true,
      connected: true,
      email: 'owner@gmail.com',
      storeKey: 'store_cloud_abc',
      rootFolderId: 'fld_root',
      backupsFolderId: 'fld_backups',
      storeFolderId: 'fld_store',
      lastBackgroundSyncAt: null,
      lastBackgroundError: null,
      needsInteractiveAuth: false,
    }),
    connect: async ({ storeKey }) => ({
      available: true,
      connected: true,
      email: 'owner@gmail.com',
      storeKey,
      rootFolderId: null,
      backupsFolderId: null,
      storeFolderId: null,
      lastBackgroundSyncAt: null,
      lastBackgroundError: null,
      needsInteractiveAuth: false,
    }),
    disconnect: async () => ({ disconnected: true }),
    ensureFolders: async (opts) => {
      foldersCalled.push(opts);
      return {
        rootFolderId: 'fld_root',
        backupsFolderId: 'fld_backups',
        storeFolderId: 'fld_store',
      };
    },
    uploadSnapshotAtomic: async ({ fileName, content, sha256, appProperties }) => {
      if (failNextUpload) {
        failNextUpload = false;
        throw new Error('انقطع الاتصال أثناء الرفع.');
      }
      const existing = [...files.values()].find((f) => f.meta.name === fileName);
      const fileId = existing ? existing.meta.fileId : `drv_${seq++}`;
      const meta: NativeDriveFileInfo = {
        fileId,
        name: fileName,
        sizeBytes: content.length,
        modifiedTime: new Date().toISOString(),
        sha256Checksum: sha256,
        appProperties,
      };
      files.set(fileId, { meta, content });
      return {
        ...meta,
        verified: !corruptVerifyOnce,
        verifiedSha256: corruptVerifyOnce ? '0'.repeat(64) : sha256,
      };
    },
    listFiles: async () => ({
      files: [...files.values()].map((f) => f.meta),
    }),
    downloadFile: async ({ fileId }) => {
      const entry = files.get(fileId);
      if (!entry) throw new Error('File not found');
      return { content: entry.content, sizeBytes: entry.content.length, name: entry.meta.name };
    },
    stageAndScheduleBackgroundSync: async () => ({ scheduled: true, workId: 'wk_1' }),
  };

  return {
    plugin,
    files,
    foldersCalled,
    setFailNextUpload: (v: boolean) => { failNextUpload = v; },
    setCorruptVerifyOnce: (v: boolean) => { corruptVerifyOnce = v; },
  };
}

function makeOutboxEvent(seq: number, dateStr: string, entity = 'sales', storeId = 1): SyncOutboxEvent {
  return {
    event_id: `evt_${storeId}_${seq}`,
    device_seq: seq,
    entity,
    store_id: storeId,
    record_id: `${entity}_${seq}`,
    operation: 'create',
    payload_hash: `hash_${seq}`,
    payload_json: '{}',
    created_at: `${dateStr}T10:00:00.000Z`,
    status: 'pending',
    attempts: 0,
    last_error: null,
  };
}

test('connect creates بقالتي برو / النسخ الاحتياطية / store folder and uploads full historical snapshot without passwords', async () => {
  const drive = makeFakeDrivePlugin();
  let state = makeStoreState();
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    sync_device_id: 'dev_1',
    status: 'active',
  };
  const outbox: SyncOutboxEvent[] = [makeOutboxEvent(1, '2026-12-10'), makeOutboxEvent(2, '2026-12-25')];

  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => outbox.filter((e) => e.status !== 'sent'),
    getAllOutboxEvents: async () => outbox,
    markOutboxSynced: async (ids) => {
      for (const e of outbox) if (ids.includes(e.event_id)) e.status = 'sent';
    },
    getCurrentDeviceSeq: async () => 2,
    saveLocalSafetySnapshot: async () => 'safety_1.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => true,
    now: () => new Date('2026-12-25T14:00:00Z'),
  });

  const res = await svc.connect();
  assert.equal(res.status.connected, true);
  assert.equal(res.status.email, 'owner@gmail.com');
  assert.equal(drive.foldersCalled[0].rootName, 'بقالتي برو');
  assert.equal(drive.foldersCalled[0].backupsName, 'النسخ الاحتياطية');
  assert.equal(drive.foldersCalled[0].storeKey, 'store_cloud_abc');
  assert.ok(res.initialUpload);
  assert.equal(res.initialUpload?.isInitialHistoricalSnapshot, true);
  assert.equal(res.initialUpload?.fileName, '2026-12-25.json');

  const stored = [...drive.files.values()][0];
  assert.ok(!stored.content.includes('super-secret-password'));
  assert.ok(!stored.content.includes('"pin_code": "1234"'));
  const parsed = JSON.parse(stored.content);
  assert.equal(parsed.data.sales.length, 1);
  assert.equal(parsed.data.expenses.length, 1);
  assert.equal(parsed.data.customer_payments.length, 1);
  assert.equal(parsed.lastDeviceSeq, 2);
  assert.equal(parsed.operationsCount, 2);
  assert.equal(outbox.every((e) => e.status === 'sent'), true);
});

test('failed or unverified Drive upload keeps pending outbox intact during 7-day offline outage and drains in order on reconnect', async () => {
  const drive = makeFakeDrivePlugin();
  let state = makeStoreState();
  let online = false;
  let currentDate = new Date('2026-12-20T09:00:00Z');
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    sync_device_id: 'dev_1',
    google_drive_connected: true,
    google_drive_email: 'owner@gmail.com',
    google_drive_store_key: 'store_cloud_abc',
    google_drive_root_folder_id: 'fld_root',
    google_drive_backups_folder_id: 'fld_backups',
    google_drive_store_folder_id: 'fld_store',
    google_drive_last_sync_date: '2026-12-19',
    google_drive_initial_snapshot_done: true,
    status: 'active',
  };
  const outbox: SyncOutboxEvent[] = [];
  for (let d = 0; d < 7; d += 1) {
    const day = `2026-12-${String(20 + d).padStart(2, '0')}`;
    outbox.push(makeOutboxEvent(d + 1, day));
  }

  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => outbox.filter((e) => e.status !== 'sent'),
    markOutboxSynced: async (ids) => {
      for (const e of outbox) if (ids.includes(e.event_id)) e.status = 'sent';
    },
    getCurrentDeviceSeq: async () => outbox.length,
    saveLocalSafetySnapshot: async () => 'safety.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => online,
    now: () => currentDate,
  });

  // 1) Offline → rejects honestly, keeps all 7 events pending!
  await assert.rejects(() => svc.uploadNow({ scheduleOnlyIfOffline: true }));
  assert.equal(outbox.filter((e) => e.status === 'pending').length, 7);

  // 2) Online but verification checksum mismatch → MUST NOT mark outbox sent!
  online = true;
  currentDate = new Date('2026-12-27T08:00:00Z');
  drive.setCorruptVerifyOnce(true);
  await assert.rejects(() => svc.uploadNow());
  assert.equal(outbox.filter((e) => e.status === 'pending').length, 7);

  // 3) Retry succeeds → seals previous day + writes today + catches up missed days + marks all 7 sent in order!
  drive.setCorruptVerifyOnce(false);
  const uploaded = await svc.uploadNow();
  assert.equal(uploaded.fileName, '2026-12-27.json');
  assert.equal(uploaded.operationsUploaded, 7);
  assert.equal(outbox.every((e) => e.status === 'sent'), true);
  assert.ok([...drive.files.values()].some((f) => f.meta.name === '2026-12-19.json'));
  const todayJson = JSON.parse([...drive.files.values()].find((f) => f.meta.name === '2026-12-27.json')!.content);
  assert.deepEqual(todayJson.missedDaysCaughtUp, [
    '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27',
  ]);
});

test('enumerateMissingDateKeys handles 30-day offline gap cleanly', () => {
  const missed = enumerateMissingDateKeys('2026-11-25', '2026-12-25');
  assert.equal(missed.length, 30);
  assert.equal(missed[0], '2026-11-26');
  assert.equal(missed[29], '2026-12-25');
});

test('restore falls back to newest healthy backup when latest file is corrupt and restores onto empty DB safely', async () => {
  const drive = makeFakeDrivePlugin();
  const originalState = makeStoreState();
  const emptyState: DatabaseState = {
    users: originalState.users,
    products: [],
    customers: [],
    sales: [],
    sale_items: [],
    returns: [],
    subscription_packages: [],
    expenses: [],
    customer_payments: [],
    customer_ledger: [],
  };
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    sync_device_id: 'dev_1',
    google_drive_connected: true,
    google_drive_email: 'owner@gmail.com',
    google_drive_store_key: 'store_cloud_abc',
    google_drive_root_folder_id: 'fld_root',
    google_drive_backups_folder_id: 'fld_backups',
    google_drive_store_folder_id: 'fld_store',
    google_drive_initial_snapshot_done: true,
    status: 'active',
  };

  let nowDate = new Date('2026-12-24T12:00:00Z');
  let sourceState = originalState;
  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => sourceState,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 1,
    saveLocalSafetySnapshot: async () => 'pre_restore_safety.json',
    applyAtomicRestore: async (next) => { sourceState = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => true,
    now: () => nowDate,
  });

  // Upload healthy Dec 24 backup
  await svc.uploadNow();

  // Upload Dec 25 backup, then corrupt its contents on Drive
  nowDate = new Date('2026-12-25T12:00:00Z');
  const dec25 = await svc.uploadNow();
  const entry = drive.files.get(dec25.fileId)!;
  const tampered = JSON.parse(entry.content);
  tampered.data.sales[0].total_amount = 999999; // tampers SHA-256!
  entry.content = JSON.stringify(tampered);

  const check = await verifyDriveEnvelopeIntegrity(tampered, 1);
  assert.equal(check.valid, false);

  // Switch to empty DB and find latest valid backup → must fall back to Dec 24!
  sourceState = emptyState;
  const candidate = await svc.findLatestValidBackup();
  assert.equal(candidate.file.dateKey, '2026-12-24');
  assert.equal(candidate.isFallback, true);
  assert.equal(candidate.skippedCorruptFiles.length, 1);

  const restored = await svc.restoreFromCandidate(candidate);
  assert.equal(restored.restoredDate, '2026-12-24');
  assert.equal(sourceState.sales.length, 1);
  assert.equal(sourceState.sales[0].total_amount, 5000);
  assert.equal(sourceState.products.length, 1);
  assert.equal(sourceState.customers[0].total_debt, 2500);
});

test('multi-device merge is append-only for financial rows, idempotent on replay, and preserves product conflicts without LWW overwrite', () => {
  const local = makeStoreState();
  const remote = makeStoreState({
    products: [
      {
        ...local.products[0],
        sale_price: 5500, // different price edited on device 2!
      },
    ],
    sales: [
      local.sales[0], // duplicate replay → must NOT double-count!
      {
        id: 100, // collides with local int id 100 but different sync_id!
        sync_id: 'sale-dev2-200',
        store_id: 1,
        customer_id: 20,
        total_amount: 3000,
        paid_amount: 3000,
        remaining_amount: 0,
        payment_type: 'نقداً',
        created_at: '2026-12-25 16:00:00',
      },
    ],
  });

  const merged = mergeDriveSnapshotsSafely(local, remote, {
    storeId: 1,
    localDeviceId: 'dev_1',
    remoteDeviceId: 'dev_2',
    nowIso: '2026-12-25T16:05:00.000Z',
  });

  assert.equal(merged.verified, true);
  // Sales went from 1 → 2 (duplicate skipped, new device-2 sale appended with remapped id!)
  assert.equal(merged.mergedState.sales.length, 2);
  assert.equal(merged.mergedBalances.totalSalesAmount, 8000);
  assert.equal(merged.skippedDuplicates.sales, 1);
  // Product price conflict MUST NOT overwrite local silently!
  assert.equal(merged.mergedState.products[0].sale_price, 5000);
  assert.equal(merged.newConflicts.length, 1);
  assert.equal(merged.newConflicts[0].entity, 'products');
  assert.deepEqual(merged.newConflicts[0].differing_fields, ['sale_price']);

  // Replay merge a second time → strictly idempotent (zero double-counting!)
  const replay = mergeDriveSnapshotsSafely(merged.mergedState, remote, {
    storeId: 1,
    localDeviceId: 'dev_1',
    remoteDeviceId: 'dev_2',
    existingConflicts: merged.conflicts,
  });
  assert.equal(replay.mergedState.sales.length, 2);
  assert.equal(replay.mergedBalances.totalSalesAmount, 8000);

  // User explicitly chooses remote price → conflict resolves cleanly
  const resolved = applyConflictResolution(
    merged.mergedState,
    merged.newConflicts[0],
    'remote',
    '2026-12-25T16:10:00.000Z',
  );
  assert.equal(resolved.nextState.products[0].sale_price, 5500);
  assert.equal(resolved.resolvedConflict.status, 'resolved_remote');
});

test('web environment honestly reports Drive unavailable without faking connection', async () => {
  const svc = createGoogleDriveBackupService({
    isNativeAvailable: () => false,
    getState: () => makeStoreState(),
    getPrefs: () => ({ user_id: 1, store_id: 1, status: 'active' }),
    savePrefs: () => undefined,
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 0,
    saveLocalSafetySnapshot: async () => 'x.json',
    applyAtomicRestore: async () => undefined,
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
  });
  await assert.rejects(() => svc.connect(), /Android/);
  const status = await svc.refreshStatus();
  assert.equal(status.available, false);
  assert.equal(status.connected, false);
});
