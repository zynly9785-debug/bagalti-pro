/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PAYMENT_REMINDER_TEMPLATE,
  formatPaymentReminderShareText,
  renderCustomPaymentReminderTemplate,
} from '../utils/customerLogic.ts';
import { AUTO_DELETE_BACKUPS_DISABLED } from '../utils/backupRetention.ts';
import {
  createGoogleDriveBackupService,
  getCandidateStoreKeys,
} from './googleDriveBackupService.ts';
import { dailyLocalSync } from './dailyLocalSyncService.ts';
import {
  BAQALATY_ROOT_FOLDER,
  BAQALATY_SUBFOLDERS,
  SCHEMA_VERSION_V150,
  assertStoreFileOwnership,
  buildDailyOperationFilePath,
  buildDurableOperationLogEntry,
  buildStoreIndexPath,
  buildStoreRootPath,
  buildWeeklyBackupFilePath,
  clearRestoreMarker,
  createWeeklyFullBackupIfDue,
  deduplicateAndOrderOperations,
  deleteUserSelectedLocalFile,
  getPendingRestoreMarker,
  isWeeklyBackupDue,
  listManagedLocalFiles,
  resolveIsolatedStoreKey,
  writeRestoreMarker,
  type StoreFolderStorageAdapter,
} from './baqalatyFolderService.ts';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { Customer, SharedPreferences } from '../types/index.ts';

function createMemoryStorage(): StoreFolderStorageAdapter & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    writeText: async (path, content) => {
      files.set(path, content);
    },
    readText: async (path) => files.get(path) ?? null,
    deleteFile: async (path) => files.delete(path),
  };
}

function makeEmptyPrefs(overrides: Partial<SharedPreferences> = {}): SharedPreferences {
  return {
    user_id: 1,
    store_id: 1,
    dark_mode: false,
    biometric_enabled: false,
    cloud_store_id: '',
    google_drive_connected: false,
    ...overrides,
  } as SharedPreferences;
}

function makeMinimalState(storeId = 1): DatabaseState {
  return {
    users: [{ id: 1, store_id: storeId, name: 'مالك', phone: '777000111', password: 'secret-password', pin_code: '1234' }],
    products: [{ id: 10, store_id: storeId, name: 'سكر', sale_price: 500, stock_qty: 20 }],
    customers: [{ id: 20, store_id: storeId, name: 'أحمد', total_debt: 1500 }],
    sales: [{ id: 30, store_id: storeId, customer_id: 20, total_amount: 1500 }],
    sale_items: [{ id: 40, store_id: storeId, sale_id: 30, product_id: 10, qty: 3, price: 500 }],
    returns: [],
    expenses: [],
    customer_payments: [],
    customer_ledger: [],
    drawer_shifts: [],
  } as unknown as DatabaseState;
}

test('v1.5.0 Reminder: unwanted line is removed from default template and custom templates render safely', () => {
  const unwantedLine = 'وإذا كنتم قد قمتم بالسداد مسبقاً، فنرجو تجاهل هذه الرسالة ولكم منّا جزيل الشكر والتقدير.';
  assert.equal(DEFAULT_PAYMENT_REMINDER_TEMPLATE.includes(unwantedLine), false);

  const customer = {
    id: 1,
    store_id: 1,
    name: 'أحمد علي',
    phone: '777123456',
    total_debt: 2500,
    next_due_at: '2026-12-30T10:00:00Z',
  } as Customer;

  const defaultMsg = formatPaymentReminderShareText({
    storeName: 'بقالة الخير',
    customer,
  });
  assert.equal(defaultMsg.includes(unwantedLine), false);
  assert.ok(defaultMsg.includes('أحمد علي'));
  assert.ok(defaultMsg.includes('بقالة الخير'));
  assert.ok(defaultMsg.includes('2026-12-30'));

  const customMsg = formatPaymentReminderShareText({
    storeName: 'متجر $$ الأمل',
    customer,
    customTemplate: 'مرحباً {customer_name}، رصيدكم لدى {store_name} هو {total_debt}\n{due_date_line}',
  });
  assert.ok(customMsg.includes('متجر $$ الأمل'), 'Dollar signs must not corrupt placeholder replacement');
  assert.ok(customMsg.includes('أحمد علي'));
  assert.ok(customMsg.includes('2026-12-30'));

  const fallbackMsg = formatPaymentReminderShareText({
    storeName: 'بقالة الخير',
    customer,
    customTemplate: '   ',
  });
  assert.equal(fallbackMsg, defaultMsg);

  const noDueLine = renderCustomPaymentReminderTemplate('تذكير {customer_name}\n\n{due_date_line}\n\nشكراً', {
    storeName: 'بقالة الخير',
    customerName: 'سعيد',
    totalDebtText: '500 ر.ي',
    formattedDue: '',
  });
  assert.equal(noDueLine.includes('موعد السداد'), false);
  assert.equal(noDueLine.includes('\n\n\n'), false);
});

test('v1.5.0 Store Isolation: cloud-linked accounts never scan generic store_local_1 alternate folder', () => {
  const storeA = makeEmptyPrefs({ store_id: 1, cloud_store_id: 'cloud-aaa-111' });
  const storeB = makeEmptyPrefs({ store_id: 1, cloud_store_id: 'cloud-bbb-222' });

  const keysA = getCandidateStoreKeys(storeA);
  const keysB = getCandidateStoreKeys(storeB);

  assert.equal(keysA.primary, 'store_cloud-aaa-111');
  assert.deepEqual(keysA.alternates, []);
  assert.equal(keysB.primary, 'store_cloud-bbb-222');
  assert.deepEqual(keysB.alternates, []);
  assert.notEqual(resolveIsolatedStoreKey(storeA), resolveIsolatedStoreKey(storeB));

  // Unlinked legacy local store still gets its local key
  const localOnly = makeEmptyPrefs({ store_id: 7, cloud_store_id: '' });
  assert.equal(getCandidateStoreKeys(localOnly).primary, 'store_local_7');
});

test('v1.5.0 Zero Auto-Deletion: AUTO_DELETE_BACKUPS_DISABLED is true and pruning never calls deleteFile', async () => {
  assert.equal(AUTO_DELETE_BACKUPS_DISABLED, true);

  let deleteCalls = 0;
  let prefs = makeEmptyPrefs({
    store_id: 1,
    cloud_store_id: 'cloud-no-delete',
    google_drive_connected: true,
    google_drive_store_folder_id: 'fld_1',
    google_drive_last_file_id: 'f_new',
  });

  const svc = createGoogleDriveBackupService({
    plugin: {
      signIn: async () => ({ email: 'a@b.com', granted: true }),
      signOut: async () => ({ signedOut: true }),
      getAuthStatus: async () => ({ connected: true, email: 'a@b.com' }),
      ensureFolderStructure: async () => ({ rootFolderId: 'r', backupsFolderId: 'b', storeFolderId: 'fld_1' }),
      listFiles: async () => ({
        files: [
          { fileId: 'f_old_1', name: '2026-01-01.json', sizeBytes: 100, modifiedTime: '2026-01-01T00:00:00Z' },
          { fileId: 'f_old_2', name: '2026-01-02.json', sizeBytes: 100, modifiedTime: '2026-01-02T00:00:00Z' },
          { fileId: 'f_new', name: '2026-12-29.json', sizeBytes: 100, modifiedTime: '2026-12-29T00:00:00Z' },
        ],
      }),
      uploadOrUpdateFile: async () => ({ fileId: 'f_new', name: '2026-12-29.json', sizeBytes: 100, modifiedTime: '2026-12-29T00:00:00Z' }),
      downloadFile: async () => ({ content: '{}' }),
      deleteFile: async () => {
        deleteCalls += 1;
        return { deleted: true };
      },
      scheduleBackgroundSync: async () => ({ scheduled: true }),
      cancelBackgroundSync: async () => ({ cancelled: true }),
      pickFileFromDrive: async () => ({ cancelled: true }),
      shareFile: async () => ({ shared: true }),
    } as never,
    getState: () => makeMinimalState(1),
    getPrefs: () => prefs,
    savePrefs: (patch) => {
      prefs = { ...prefs, ...patch };
    },
    getPendingOutboxEvents: async () => [],
    getAllOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 1,
    saveLocalSafetySnapshot: async () => 'safety_local.json',
    applyAtomicRestore: async () => undefined,
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    flushPendingWrites: async () => undefined,
    isOnline: () => true,
  });

  const pruned = await svc.pruneObsoleteDriveBackups();
  assert.equal(pruned, 0);
  assert.equal(deleteCalls, 0);
});

test('v1.5.0 Account Switch Cache Reset: resetActiveAccountCache executes cleanly', () => {
  assert.doesNotThrow(() => dailyLocalSync.resetActiveAccountCache());
});

test('v1.5.0 Organized Arabic Folders, Daily Paths & Weekly Full Backups (never auto-deletes)', async () => {
  const storage = createMemoryStorage();
  let prefs = makeEmptyPrefs({
    store_id: 1,
    cloud_store_id: 'cloud-store-x',
    local_operation_seq: 42,
  });
  const savePrefs = (patch: Partial<SharedPreferences>) => {
    prefs = { ...prefs, ...patch };
  };

  const storeKey = resolveIsolatedStoreKey(prefs);
  assert.equal(storeKey, 'store_cloud-store-x');
  assert.equal(buildStoreRootPath(storeKey), `${BAQALATY_ROOT_FOLDER}/store_cloud-store-x`);
  assert.equal(
    buildDailyOperationFilePath(storeKey, '2026-12-29'),
    `${BAQALATY_ROOT_FOLDER}/store_cloud-store-x/${BAQALATY_SUBFOLDERS.dailyOperations}/2026/12/2026-12-29.json`,
  );
  assert.equal(
    buildWeeklyBackupFilePath(storeKey, '2026-12-29'),
    `${BAQALATY_ROOT_FOLDER}/store_cloud-store-x/${BAQALATY_SUBFOLDERS.weeklyBackups}/backup-2026-12-29.json`,
  );
  assert.equal(
    buildStoreIndexPath(storeKey),
    `${BAQALATY_ROOT_FOLDER}/store_cloud-store-x/store-index.json`,
  );

  // Day 1: weekly backup is due and created
  const day1 = new Date('2026-12-01T10:00:00.000Z');
  assert.equal(isWeeklyBackupDue(prefs.weekly_backup_last_created_at, day1.getTime()), true);
  const res1 = await createWeeklyFullBackupIfDue({
    storage,
    state: makeMinimalState(1),
    prefs,
    savePrefs,
    now: day1,
  });
  assert.equal(res1.created, true);
  assert.ok(res1.path && res1.envelope);
  assert.equal(res1.envelope!.schemaVersion, SCHEMA_VERSION_V150);
  // Secrets stripped from serialized backup
  const savedWeek1 = storage.files.get(res1.path!)!;
  assert.equal(savedWeek1.includes('secret-password'), false);
  assert.equal(savedWeek1.includes('"pin_code": "1234"'), false);

  // Day 3: not yet 7 days, skip
  const day3 = new Date('2026-12-03T10:00:00.000Z');
  assert.equal(isWeeklyBackupDue(prefs.weekly_backup_last_created_at, day3.getTime()), false);
  const res2 = await createWeeklyFullBackupIfDue({
    storage,
    state: makeMinimalState(1),
    prefs,
    savePrefs,
    now: day3,
  });
  assert.equal(res2.created, false);

  // Day 9: 8 days passed, creates second weekly backup WITHOUT deleting first!
  const day9 = new Date('2026-12-09T10:00:00.000Z');
  assert.equal(isWeeklyBackupDue(prefs.weekly_backup_last_created_at, day9.getTime()), true);
  const res3 = await createWeeklyFullBackupIfDue({
    storage,
    state: makeMinimalState(1),
    prefs,
    savePrefs,
    now: day9,
  });
  assert.equal(res3.created, true);
  assert.ok(storage.files.has(res1.path!), 'Previous weekly backup must never be auto-deleted');
  assert.ok(storage.files.has(res3.path!), 'New weekly backup must exist');

  const files = await listManagedLocalFiles({ storage, prefs });
  assert.equal(files.length, 2);

  // Delete without explicit user confirmation MUST fail
  const deniedUnconfirmed = await deleteUserSelectedLocalFile({
    storage,
    prefs,
    entry: files[0],
    confirmedByUser: false,
  });
  assert.equal(deniedUnconfirmed.deleted, false);
  assert.ok(storage.files.has(files[0].path));

  // Cross-store ownership check MUST reject Store B trying to delete Store A's file
  const otherStorePrefs = makeEmptyPrefs({ store_id: 2, cloud_store_id: 'cloud-store-y' });
  assert.equal(assertStoreFileOwnership(files[0], otherStorePrefs), false);
  const deniedCrossStore = await deleteUserSelectedLocalFile({
    storage,
    prefs: otherStorePrefs,
    entry: files[0],
    confirmedByUser: true,
  });
  assert.equal(deniedCrossStore.deleted, false);
  assert.ok(storage.files.has(files[0].path));

  // Confirmed deletion by owning store deletes ONLY that single selected file
  const okDel = await deleteUserSelectedLocalFile({
    storage,
    prefs,
    entry: files[1],
    confirmedByUser: true,
  });
  assert.equal(okDel.deleted, true);
  assert.equal(storage.files.has(files[1].path), false);
  assert.equal(storage.files.has(files[0].path), true);
});

test('v1.5.0 Durable Operation Log: checksum, deduplication, ordering, and restore crash marker', () => {
  const prefs = makeEmptyPrefs({
    store_id: 1,
    cloud_store_id: 'cloud-op-log',
    sync_device_id: 'dev_pixel_1',
  });

  const op2 = buildDurableOperationLogEntry({
    prefs,
    sequenceNumber: 2,
    type: 'sale_created',
    payload: { sale_id: 102, total: 800 },
    occurredAt: '2026-12-29T10:02:00Z',
  });
  const op1 = buildDurableOperationLogEntry({
    prefs,
    sequenceNumber: 1,
    type: 'sale_created',
    payload: { sale_id: 101, total: 500 },
    occurredAt: '2026-12-29T10:01:00Z',
  });
  const op1Dup = { ...op1 };

  assert.equal(op1.store_id, 'store_cloud-op-log');
  assert.equal(op1.device_id, 'dev_pixel_1');
  assert.equal(op1.sync_status, 'pending');
  assert.equal(op1.schema_version, SCHEMA_VERSION_V150);
  assert.ok(op1.checksum.length >= 8);

  const ordered = deduplicateAndOrderOperations([op2, op1Dup, op1]);
  assert.equal(ordered.length, 2);
  assert.equal(ordered[0].sequence_number, 1);
  assert.equal(ordered[1].sequence_number, 2);

  // Restore crash-recovery marker lifecycle
  let prefState = makeEmptyPrefs();
  const save = (patch: Partial<SharedPreferences>) => {
    prefState = { ...prefState, ...patch };
  };
  assert.equal(getPendingRestoreMarker(prefState), null);
  writeRestoreMarker(save, {
    restoreId: 'rst_1',
    storeKey: 'store_cloud-op-log',
    sourceFile: 'backup-2026-12-29.json',
    stage: 'swapping',
    startedAt: '2026-12-29T10:10:00Z',
    safetySnapshotPath: 'safety_1.json',
  });
  assert.equal(getPendingRestoreMarker(prefState)?.restoreId, 'rst_1');
  clearRestoreMarker(save);
  assert.equal(getPendingRestoreMarker(prefState), null);
});
