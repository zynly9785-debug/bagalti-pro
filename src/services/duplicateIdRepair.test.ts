/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import { SQLiteDatabaseHelper } from '../db/sqlite-simulation.ts';
import { mergeRemote } from './syncService.ts';
import { mergeDriveSnapshotsSafely } from './googleDriveMergeEngine.ts';
import {
  computeBackupBalances,
  validateBackupStructureSync,
} from './backupIntegrity.ts';
import {
  auditDatabaseState,
  executeSafeRepairWithBackup,
  planSafeDatabaseRepair,
} from './databaseIntegrityRepair.ts';
import {
  buildDriveDailyEnvelope,
  createGoogleDriveBackupService,
  verifyDriveEnvelopeIntegrity,
} from './googleDriveBackupService.ts';
import {
  base64ToBytes,
  gunzipBytes,
} from '../utils/backupCompression.ts';
import type { SharedPreferences } from '../types/index.ts';

function createBaseState(): DatabaseState {
  return {
    users: [
      {
        id: 1,
        store_name: 'بقالتي برو',
        owner_name: 'المالك',
        phone: '777000111',
        password: '',
        governorate: 'صنعاء',
        district: 'السبعين',
        neighborhood: 'حدة',
        pin_code: '1234',
        subscription_start: 1700000000000,
        subscription_end: 1900000000000,
        created_at: '2026-12-01T08:00:00.000Z',
        role: 'merchant',
        status: 'active',
      },
    ],
    products: [
      {
        id: 1,
        store_id: 1,
        name: 'سكر',
        barcode: '1001',
        sale_price: 500,
        cost_price: 400,
        quantity: 20,
        unit_type: 'قطعة',
        min_stock: 5,
        is_active: 1,
        sync_id: 'prod-1',
      },
      {
        id: 2,
        store_id: 1,
        name: 'شاي',
        barcode: '1002',
        sale_price: 300,
        cost_price: 220,
        quantity: 15,
        unit_type: 'قطعة',
        min_stock: 5,
        is_active: 1,
        sync_id: 'prod-2',
      },
    ],
    customers: [
      {
        id: 1,
        store_id: 1,
        name: 'أحمد',
        phone: '777111222',
        total_debt: 400,
        sync_id: 'cust-1',
      },
    ],
    sales: [
      {
        id: 101,
        store_id: 1,
        customer_id: 1,
        customer_name: 'أحمد',
        total_amount: 1000,
        paid_amount: 600,
        remaining_amount: 400,
        payment_type: 'آجل',
        created_at: '2026-12-20 10:00:00',
        sync_id: 'sale-101',
      },
    ],
    sale_items: [
      {
        id: 1,
        sale_id: 101,
        product_id: 2,
        product_name: 'شاي',
        qty: 2,
        price: 500,
        sync_id: 'si-1',
      },
    ],
    returns: [],
    subscription_packages: [],
    parked_sales: [],
    expenses: [
      {
        id: 1,
        store_id: 1,
        category: 'كهرباء',
        payment_method: 'نقداً',
        amount: 250,
        date: '2026-12-20',
        created_at: '2026-12-20 12:00:00',
        sync_id: 'exp-1',
      },
    ],
    customer_payments: [
      {
        id: 1,
        store_id: 1,
        customer_id: 1,
        amount: 100,
        method: 'نقداً',
        receipt_number: 'RC-1',
        created_at: '2026-12-21 09:00:00',
        sync_id: 'pay-1',
      },
    ],
    customer_ledger: [],
    customer_payment_plans: [],
    customer_communications: [],
    customer_merge_records: [],
    drawer_shifts: [],
    quick_products: [
      { store_id: 1, product_id: 2, sync_id: 'qp-local-old' },
    ],
    share_outbox: [],
    store_notifications: [],
    drawer_close_reports: [],
    sync_tombstones: [],
  };
}

test('Root cause 1: syncService.mergeRemote NEVER creates duplicate quick_products (1:2) when remote sync_id differs or local sync_id is missing', () => {
  const state = createBaseState();
  // Case A: local row has NO sync_id; remote row has sync_id 'qp-remote-1' for same (store_id=1, product_id=2)
  state.quick_products = [{ store_id: 1, product_id: 2 }];

  mergeRemote(
    state,
    [
      {
        store_id: 'cloud-1',
        entity: 'quick_product',
        record_id: 'qp-remote-1',
        record_data: {
          store_id: 1,
          product_id: 2,
          _product_sync_id: 'prod-2',
          _sync_updated_at: '2026-12-26T10:00:00.000Z',
        },
        device_id: 'dev-2',
        updated_at: '2026-12-26T10:00:00.000Z',
      },
      // Case B: second remote row with ANOTHER sync_id for the exact same (1:2)
      {
        store_id: 'cloud-1',
        entity: 'quick_product',
        record_id: 'qp-remote-2',
        record_data: {
          store_id: 1,
          product_id: 2,
          _product_sync_id: 'prod-2',
          _sync_updated_at: '2026-12-26T11:00:00.000Z',
        },
        device_id: 'dev-3',
        updated_at: '2026-12-26T11:00:00.000Z',
      },
      // Case C: invalid unresolved product must never become product_id=0
      {
        store_id: 'cloud-1',
        entity: 'quick_product',
        record_id: 'qp-bad-orphan',
        record_data: {
          store_id: 1,
          _product_sync_id: 'does-not-exist',
          _sync_updated_at: '2026-12-26T11:00:00.000Z',
        },
        device_id: 'dev-3',
        updated_at: '2026-12-26T11:00:00.000Z',
      },
    ],
    1,
  );

  assert.equal(state.quick_products!.length, 1);
  assert.equal(state.quick_products![0].store_id, 1);
  assert.equal(state.quick_products![0].product_id, 2);
  assert.equal(state.quick_products![0].sync_id, 'qp-remote-2');
  const check = validateBackupStructureSync(state, { expectedStoreId: 1 });
  assert.equal(check.valid, true, check.errors.join(' | '));
});

test('Root cause 2: googleDriveMergeEngine prevents duplicate quick_products (1:2) AND integer ID collisions in products/customers', () => {
  const local = createBaseState();
  const remote = createBaseState();
  remote.quick_products = [{ store_id: 1, product_id: 2, sync_id: 'qp-remote-different' }];
  // Conflicting product sharing integer id=2 with different sync_id
  remote.products.push({
    id: 2,
    store_id: 1,
    name: 'شاي أخضر مختلف',
    barcode: '9999',
    sale_price: 999,
    cost_price: 500,
    quantity: 3,
    unit_type: 'قطعة',
    min_stock: 5,
    is_active: 1,
    sync_id: 'prod-2-other-device',
  });
  remote.products = remote.products.filter((p) => p.sync_id !== 'prod-2');

  const merged = mergeDriveSnapshotsSafely(local, remote, {
    storeId: 1,
    localDeviceId: 'dev-local',
    remoteDeviceId: 'dev-remote',
  });

  // Zero duplicate quick_products (1:2)
  assert.equal(merged.mergedState.quick_products!.length, 1);
  // Zero duplicate product integer id=2, local record preserved, conflict logged!
  assert.equal(merged.mergedState.products.filter((p) => p.id === 2).length, 1);
  assert.equal(merged.mergedState.products.find((p) => p.id === 2)?.name, 'شاي');
  assert.ok(merged.newConflicts.some((c) => c.entity === 'products' && c.record_id === '2'));
  const check = validateBackupStructureSync(merged.mergedState, { expectedStoreId: 1 });
  assert.equal(check.valid, true, check.errors.join(' | '));
});

test('Root cause 3: toggleQuickProduct deduplicates corrupted localStorage [2, 2] and assigns sync_id', () => {
  const storage = new Map<string, string>([['bagalti_quick_1', '[2, 2, 2]']]);
  const prevStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  };
  try {
    const helper = new SQLiteDatabaseHelper();
    helper.restoreFromRawState(createBaseState());
    assert.equal(helper.getQuickProducts(1).length, 1);

    // Toggle off removes ALL duplicate occurrences of product_id=2 and records tombstone
    helper.toggleQuickProduct(1, 2);
    assert.equal(helper.getQuickProducts(1).length, 0);
    assert.equal(helper.getRawState().quick_products!.length, 0);
    assert.equal(storage.get('bagalti_quick_1'), '[]');

    // Toggle back on inserts exactly one row with a sync_id
    helper.toggleQuickProduct(1, 2);
    const qp = helper.getRawState().quick_products!;
    assert.equal(qp.length, 1);
    assert.equal(qp[0].product_id, 2);
    assert.ok(qp[0].sync_id);
  } finally {
    (globalThis as any).localStorage = prevStorage;
  }
});

test('Strict validation STILL rejects duplicate quick_products (1:2); audit & safe repair preserve conflicting data and archive duplicates with pre-repair backup and rollback', async () => {
  const corrupted = createBaseState();
  // Exact real-world duplicate reported by user: (1:2) in quick_products
  corrupted.quick_products = [
    { store_id: 1, product_id: 2, sync_id: 'qp-old' },
    { store_id: 1, product_id: 2, sync_id: 'qp-new' },
  ];
  // Also add a REAL conflicting product duplicate (must NEVER be auto-deleted or overwritten!)
  corrupted.products.push({
    id: 1,
    store_id: 1,
    name: 'سكر معدل متعارض',
    barcode: '1001',
    sale_price: 750,
    cost_price: 400,
    quantity: 5,
    unit_type: 'قطعة',
    min_stock: 5,
    is_active: 1,
    sync_id: 'prod-1-conflict',
  });

  // 1) Pre-upload validation MUST stay strict and reject both!
  const strictCheck = validateBackupStructureSync(corrupted, { expectedStoreId: 1 });
  assert.equal(strictCheck.valid, false);
  assert.ok(strictCheck.errors.some((e) => e.includes('معرّف مكرر (1:2) في الجدول quick_products')));
  assert.ok(strictCheck.errors.some((e) => e.includes('معرّف مكرر (1) في الجدول products')));

  // 2) Audit accurately separates safe identical shortcut vs unresolved conflict
  const audit = auditDatabaseState(corrupted, 1);
  assert.equal(audit.valid, false);
  assert.equal(audit.safeRepairableGroups.length, 1);
  assert.equal(audit.safeRepairableGroups[0].collection, 'quick_products');
  assert.equal(audit.safeRepairableGroups[0].key, '1:2');
  assert.equal(audit.unresolvedConflicts.length, 1);
  assert.equal(audit.unresolvedConflicts[0].collection, 'products');
  assert.equal(audit.unresolvedConflicts[0].key, '1');

  // 3) Plan keeps BOTH conflicting product rows untouched, deduplicates quick_products (1:2), archives raw duplicate
  const plan = planSafeDatabaseRepair(corrupted, { expectedStoreId: 1 });
  assert.equal(plan.repairedState.quick_products!.length, 1);
  assert.equal(plan.archivedDuplicates.length, 1);
  assert.equal(plan.archivedDuplicates[0].collection, 'quick_products');
  assert.equal(plan.repairedState.products.filter((p) => p.id === 1).length, 2); // NEVER auto-deleted!
  assert.equal(plan.financialBalancesPreserved, true);

  // 4) Simulated SQLite write failure triggers automatic Rollback without losing data
  let liveState = JSON.parse(JSON.stringify(corrupted)) as DatabaseState;
  const savedBackups: Array<{ key: string; sha256: string; json: string }> = [];
  let rollbackCalled = false;

  const failedRun = await executeSafeRepairWithBackup({
    getState: () => liveState,
    expectedStoreId: 1,
    applyAtomicState: async () => {
      throw new Error('DISK_FULL_SIMULATED');
    },
    rollbackAtomicState: async (prev) => {
      rollbackCalled = true;
      liveState = prev;
    },
    savePreRepairBackup: async (p) => {
      savedBackups.push(p);
    },
  });

  assert.equal(failedRun.applied, false);
  assert.equal(failedRun.rolledBack, true);
  assert.equal(rollbackCalled, true);
  assert.equal(savedBackups.length, 1);
  assert.equal(liveState.quick_products!.length, 2); // untouched!
});

test('End-to-end: blocked duplicate (1:2) -> safe repair w/ local backup -> GZIP upload -> download -> restore -> 0 duplicates & exact financial parity', async () => {
  let liveState = createBaseState();
  liveState.quick_products = [
    { store_id: 1, product_id: 2, sync_id: 'qp-dup-a' },
    { store_id: 1, product_id: 2, sync_id: 'qp-dup-b' },
  ];
  const initialBalances = computeBackupBalances(liveState);

  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    status: 'active',
    is_suspended_flag: false,
    biometric_enabled: false,
    google_drive_connected: true,
    google_drive_email: 'owner@example.com',
    google_drive_store_key: 'store_local_1',
    sync_device_id: 'dev-1',
    google_drive_initial_snapshot_done: false,
    currency_symbol: 'ر.ي',
    thermal_printer: 'XP-58',
  };

  const driveFiles = new Map<string, { fileId: string; name: string; bytesBase64: string; rawSize: number; sha256: string; appProperties: Record<string, string>; modifiedTime: string }>();
  const mockPlugin = {
    getStatus: async () => ({ available: true, connected: true, email: 'owner@example.com' }),
    connect: async () => ({ connected: true, email: 'owner@example.com' }),
    disconnect: async () => ({ disconnected: true }),
    ensureFolders: async () => ({
      rootFolderId: 'r1',
      backupsFolderId: 'b1',
      storeFolderId: 's1',
      resolvedStoreKey: 'store_local_1',
      duplicateFolderCount: 0,
      alternateStoreFolders: [],
    }),
    uploadSnapshotAtomic: async (req: any) => {
      const id = `file-${driveFiles.size + 1}`;
      const rawBytes = req.encoding === 'gzip' && req.base64 ? base64ToBytes(req.base64) : new TextEncoder().encode(req.content || '');
      const modifiedTime = '2026-12-26T12:00:00.000Z';
      driveFiles.set(id, {
        fileId: id,
        name: req.fileName,
        bytesBase64: req.base64 || '',
        rawSize: rawBytes.byteLength,
        sha256: req.sha256,
        appProperties: req.appProperties || {},
        modifiedTime,
      });
      return {
        fileId: id,
        name: req.fileName,
        sizeBytes: rawBytes.byteLength,
        modifiedTime,
        sha256Checksum: req.sha256,
        appProperties: req.appProperties || {},
        verified: true,
        verifiedSha256: req.sha256,
        compressed: req.encoding === 'gzip',
      };
    },
    listFiles: async () => ({
      files: Array.from(driveFiles.values()).map((f) => ({
        fileId: f.fileId,
        name: f.name,
        sizeBytes: f.rawSize,
        modifiedTime: f.modifiedTime,
        sha256Checksum: f.sha256,
        appProperties: f.appProperties,
      })),
      folderValid: true,
      nextPageChecked: true,
    }),
    downloadFile: async ({ fileId }: { fileId: string }) => {
      const f = driveFiles.get(fileId)!;
      const text = new TextDecoder().decode(await gunzipBytes(base64ToBytes(f.bytesBase64)));
      return {
        content: text,
        sizeBytes: f.rawSize,
        wasCompressed: true,
        name: f.name,
      };
    },
    deleteFile: async ({ fileId }: { fileId: string }) => {
      driveFiles.delete(fileId);
      return { deleted: true, fileId };
    },
    stageAndScheduleBackgroundSync: async () => ({ scheduled: true, workId: 'wk_1' }),
    recordDiagnostic: async () => ({ available: true, connected: true, email: 'owner@example.com' }),
  };

  const service = createGoogleDriveBackupService({
    getState: () => liveState,
    getPrefs: () => prefs,
    savePrefs: (patch) => {
      prefs = { ...prefs, ...patch };
    },
    getPendingOutboxEvents: async () => [],
    getAllOutboxEvents: async () => [],
    markOutboxSynced: async () => {},
    getCurrentDeviceSeq: async () => 0,
    saveLocalSafetySnapshot: async () => 'safety.json',
    applyAtomicRestore: async (next) => {
      liveState = JSON.parse(JSON.stringify(next)) as DatabaseState;
    },
    setWritesPaused: () => {},
    setSyncPaused: () => {},
    isNativeAvailable: () => true,
    isOnline: () => true,
    plugin: mockPlugin as any,
    now: () => new Date('2026-12-26T12:00:00.000Z'),
  });

  // 1) Pre-repair upload MUST be blocked with the exact Arabic message!
  await assert.rejects(
    () => service.uploadNow({ forceInitial: true }),
    /معرّف مكرر \(1:2\) في الجدول quick_products/,
  );

  // 2) Run safe repair with mandatory pre-repair local backup & archive
  const backups: string[] = [];
  const archived: unknown[] = [];
  const repairResult = await executeSafeRepairWithBackup({
    getState: () => liveState,
    expectedStoreId: 1,
    applyAtomicState: async (next) => {
      liveState = JSON.parse(JSON.stringify(next)) as DatabaseState;
    },
    rollbackAtomicState: async (prev) => {
      liveState = JSON.parse(JSON.stringify(prev)) as DatabaseState;
    },
    savePreRepairBackup: async (b) => {
      backups.push(b.sha256);
    },
    saveArchiveRecords: async (entries) => {
      archived.push(...entries);
    },
  });

  assert.equal(repairResult.applied, true);
  assert.equal(backups.length, 1);
  assert.equal(archived.length, 1);
  assert.equal(repairResult.postRepairValid, true);
  assert.equal(repairResult.financialBalancesPreserved, true);

  // 3) Upload compressed backup to Drive — now succeeds cleanly!
  const uploadRes = await service.uploadNow({ forceInitial: true });
  assert.ok(uploadRes.fileId);
  assert.ok(uploadRes.fileName.endsWith('.json.gz'));

  // 4) Download, decompress, verify envelope integrity
  const downloaded = await mockPlugin.downloadFile({ fileId: uploadRes.fileId });
  const parsed = JSON.parse(downloaded.content);
  const envCheck = await verifyDriveEnvelopeIntegrity(parsed, 1);
  assert.equal(envCheck.valid, true, envCheck.errors.join(' | '));

  // 5) Restore from Drive & verify zero duplicates + exact financial parity!
  const listed = await service.listDailyFiles();
  const targetFile = listed.find((f) => f.fileId === uploadRes.fileId)!;
  const candidate = await service.inspectBackupFile(targetFile);
  await service.restoreFromCandidate(candidate);

  const postRestoreAudit = auditDatabaseState(liveState, 1);
  assert.equal(postRestoreAudit.valid, true);
  assert.equal(postRestoreAudit.totalDuplicateGroups, 0);
  assert.equal(liveState.quick_products!.length, 1);
  assert.deepEqual(computeBackupBalances(liveState), initialBalances);
  assert.equal(liveState.products.length, 2);
  assert.equal(liveState.sales.length, 1);
  assert.equal(liveState.customer_payments!.length, 1);
  assert.equal(liveState.expenses!.length, 1);
});
