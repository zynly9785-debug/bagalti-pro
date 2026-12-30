/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SyncOutboxEvent } from '../db/NativeSqliteStore.ts';
import type { SharedPreferences } from '../types/index.ts';
import { decodeBackupPayloadToJson } from '../utils/backupCompression.ts';
import {
  buildDriveDailyEnvelope,
  createGoogleDriveBackupService,
  enumerateMissingDateKeys,
  extractSafeStorePreferences,
  toUserArabicDriveError,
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
        created_at: '2026-01-01T08:00:00.000Z',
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
        registered_at: '2026-01-10',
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
        created_at: '2026-01-15 08:00:00',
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
  const files = new Map<string, { folderId: string; meta: NativeDriveFileInfo; content: string }>();
  const foldersCalled: Array<{
    rootName: string;
    backupsName: string;
    storeKey: string;
    preferredStoreFolderId?: string | null;
    alternateStoreKeys?: string[];
    forceRefresh?: boolean;
  }> = [];
  let failNextUpload: Error | null = null;
  let failListOnce: Error | null = null;
  let corruptVerifyOnce = false;
  let activeStoreFolderId = 'fld_store';
  let alternateFolders: Array<{ storeKey: string; folderId: string }> = [];
  let duplicateFolderCount = 0;
  let seq = 1;

  const plugin: GoogleDriveBackupPluginInterface = {
    getStatus: async () => ({
      available: true,
      connected: true,
      email: 'owner@gmail.com',
      storeKey: 'store_cloud_abc',
      rootFolderId: 'fld_root',
      backupsFolderId: 'fld_backups',
      storeFolderId: activeStoreFolderId,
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
        storeFolderId: activeStoreFolderId,
        resolvedStoreKey: opts.storeKey,
        duplicateFolderCount,
        alternateStoreFolders: alternateFolders,
      };
    },
    uploadSnapshotAtomic: async ({ storeFolderId, fileName, content, base64, encoding, sha256, appProperties }) => {
      if (failNextUpload) {
        const err = failNextUpload;
        failNextUpload = null;
        throw err;
      }
      const existing = [...files.values()].find(
        (f) => f.folderId === storeFolderId && f.meta.name === fileName,
      );
      const fileId = existing ? existing.meta.fileId : `drv_${seq++}`;
      const decoded = encoding === 'gzip' && base64
        ? await decodeBackupPayloadToJson({ base64, fileName })
        : { json: content || '', wasCompressed: false, rawBytes: (content || '').length };
      const wireBytes = encoding === 'gzip' && base64 ? Buffer.from(base64, 'base64').byteLength : (content || '').length;
      const meta: NativeDriveFileInfo = {
        fileId,
        name: fileName,
        sizeBytes: wireBytes,
        modifiedTime: new Date().toISOString(),
        sha256Checksum: sha256,
        appProperties,
      };
      files.set(fileId, { folderId: storeFolderId, meta, content: decoded.json });
      return {
        ...meta,
        verified: !corruptVerifyOnce,
        verifiedSha256: corruptVerifyOnce ? '0'.repeat(64) : sha256,
      };
    },
    listFiles: async ({ storeFolderId }) => {
      if (failListOnce) {
        const err = failListOnce;
        failListOnce = null;
        throw err;
      }
      return {
        files: [...files.values()]
          .filter((f) => f.folderId === storeFolderId)
          .map((f) => f.meta),
        folderValid: true,
        nextPageChecked: true,
      };
    },
    downloadFile: async ({ fileId }) => {
      const entry = files.get(fileId);
      if (!entry) throw Object.assign(new Error('File not found'), { code: 'file_missing' });
      return { content: entry.content, sizeBytes: entry.meta.sizeBytes || entry.content.length, name: entry.meta.name };
    },
    deleteFile: async ({ fileId }) => {
      files.delete(fileId);
      return { deleted: true, fileId };
    },
    stageAndScheduleBackgroundSync: async () => ({ scheduled: true, workId: 'wk_1' }),
    recordDiagnostic: async () => ({
      available: true,
      connected: true,
      email: 'owner@gmail.com',
      storeKey: 'store_cloud_abc',
      rootFolderId: 'fld_root',
      backupsFolderId: 'fld_backups',
      storeFolderId: activeStoreFolderId,
      lastBackgroundSyncAt: null,
      lastBackgroundError: null,
      needsInteractiveAuth: false,
    }),
  };

  return {
    plugin,
    files,
    foldersCalled,
    setFailNextUpload: (v: Error | boolean) => {
      failNextUpload = typeof v === 'boolean' ? (v ? new Error('انقطع الاتصال أثناء الرفع.') : null) : v;
    },
    setFailListOnce: (err: Error | null) => {
      failListOnce = err;
    },
    setCorruptVerifyOnce: (v: boolean) => {
      corruptVerifyOnce = v;
    },
    setActiveStoreFolderId: (id: string) => {
      activeStoreFolderId = id;
    },
    setAlternateFolders: (alts: Array<{ storeKey: string; folderId: string }>) => {
      alternateFolders = alts;
    },
    setDuplicateFolderCount: (n: number) => {
      duplicateFolderCount = n;
    },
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

test('connect creates بقالتي برو / النسخ الاحتياطية / store folder and uploads full historical snapshot since January with safe preferences and zero secrets', async () => {
  const drive = makeFakeDrivePlugin();
  let state = makeStoreState();
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    last_cloud_sync_at: '2026-12-25T10:00:00.000Z',
    sync_device_id: 'dev_1',
    currency_symbol: 'ر.س',
    receipt_footer: 'شكراً لزيارتكم',
    offline_password_hash: 'SECRET_HASH_MUST_NOT_LEAK',
    status: 'active',
  };
  const outbox: SyncOutboxEvent[] = [makeOutboxEvent(1, '2026-01-15'), makeOutboxEvent(2, '2026-12-25')];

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
  assert.equal(res.status.initialSnapshotDone, true);
  assert.equal(drive.foldersCalled[0].rootName, 'بقالتي برو');
  assert.equal(drive.foldersCalled[0].backupsName, 'النسخ الاحتياطية');
  assert.equal(drive.foldersCalled[0].storeKey, 'store_cloud_abc');
  assert.ok(res.initialUpload);
  assert.equal(res.initialUpload?.isInitialHistoricalSnapshot, true);
  assert.equal(res.initialUpload?.dataStartDate, '2026-01-01');
  assert.equal(res.initialUpload?.completenessStatus, 'complete');

  const stored = [...drive.files.values()][0];
  assert.ok(!stored.content.includes('super-secret-password'));
  assert.ok(!stored.content.includes('SECRET_HASH_MUST_NOT_LEAK'));
  assert.ok(!stored.content.includes('"pin_code": "1234"'));
  const parsed = JSON.parse(stored.content);
  assert.equal(parsed.data.sales[0].created_at, '2026-01-15 08:00:00');
  assert.equal(parsed.storePreferences.currency_symbol, 'ر.س');
  assert.equal(parsed.storePreferences.receipt_footer, 'شكراً لزيارتكم');
  assert.equal(parsed.dataStartDate, '2026-01-01');
  assert.equal(outbox.every((e) => e.status === 'sent'), true);
});

test('failed initial historical upload keeps initialSnapshotDone=false and allows retry without disconnecting', async () => {
  const drive = makeFakeDrivePlugin();
  drive.setFailNextUpload(Object.assign(new Error('HTTP 503 Backend Error'), { code: 'server_error' }));
  let state = makeStoreState();
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    sync_device_id: 'dev_1',
    status: 'active',
  };

  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 1,
    saveLocalSafetySnapshot: async () => 's.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => true,
    now: () => new Date('2026-12-25T14:00:00Z'),
  });

  const first = await svc.connect();
  assert.equal(first.status.connected, true);
  assert.equal(first.status.initialSnapshotDone, false);
  assert.ok(first.initialUploadError);
  assert.ok(!/503|HTTP|Exception/i.test(first.initialUploadError!));
  assert.equal(drive.files.size, 0);

  // Retry succeeds WITHOUT disconnecting!
  const retry = await svc.uploadNow({ forceInitial: true });
  assert.equal(retry.isInitialHistoricalSnapshot, true);
  assert.equal(prefs.google_drive_initial_snapshot_done, true);
  assert.equal(prefs.google_drive_last_error, '');
  assert.equal(drive.files.size, 1);
});

test('manual restore catalog shows all backups newest-to-oldest, handles alternate storeKey folders, blocks wrong store, and restores user-chosen older backup with preferences', async () => {
  const drive = makeFakeDrivePlugin();
  let state = makeStoreState();
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    last_cloud_sync_at: '2026-12-20T09:00:00.000Z',
    sync_device_id: 'dev_1',
    currency_symbol: 'ر.ي',
    status: 'active',
  };

  let currentDate = new Date('2026-12-10T10:00:00Z');
  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 5,
    saveLocalSafetySnapshot: async () => 'safety.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => true,
    now: () => currentDate,
  });

  // Upload older Dec 10 backup into LEGACY alternate folder (store_local_1)
  drive.setActiveStoreFolderId('fld_legacy_local');
  prefs = { ...prefs, google_drive_connected: true, google_drive_email: 'owner@gmail.com', google_drive_store_key: 'store_local_1', currency_symbol: 'د.أ' };
  const dec10 = await svc.uploadNow({ forceInitial: true });

  // Switch active folder to new cloud storeKey folder (simulating a fresh device/folder) and upload Dec 20 backup
  drive.setActiveStoreFolderId('fld_cloud_new');
  drive.setAlternateFolders([{ storeKey: 'store_local_1', folderId: 'fld_legacy_local' }]);
  prefs = {
    ...prefs,
    google_drive_store_key: 'store_cloud_abc',
    google_drive_store_folder_id: 'fld_cloud_new',
    google_drive_last_sync_date: '',
    currency_symbol: 'ر.س',
  };
  currentDate = new Date('2026-12-20T10:00:00Z');
  await svc.uploadNow();

  // Add a fake backup from another store (store_id=2) to verify isolation
  const dec22Wrong = JSON.parse(drive.files.get(dec10.fileId)!.content);
  dec22Wrong.store_id = 2;
  dec22Wrong.data.products[0].store_id = 2;
  drive.files.set('drv_other_store', {
    folderId: 'fld_cloud_new',
    meta: {
      fileId: 'drv_other_store',
      name: '2026-12-22.json',
      sizeBytes: 500,
      modifiedTime: '2026-12-22T10:00:00Z',
    },
    content: JSON.stringify(dec22Wrong),
  });

  const catalog = await svc.listRestoreCatalog();
  assert.equal(catalog.length, 3);
  assert.equal(catalog[0].file.dateKey, '2026-12-22');
  assert.equal(catalog[0].status, 'store_mismatch');
  assert.equal(catalog[0].errorAr, 'هذه النسخة لا تخص متجرك.');
  assert.equal(catalog[1].file.dateKey, '2026-12-20');
  assert.equal(catalog[1].status, 'valid');
  assert.equal(catalog[2].file.dateKey, '2026-12-10');
  assert.equal(catalog[2].status, 'valid');
  assert.equal(catalog[2].dataStartDate, '2026-01-01');

  // Explicitly choose the older Dec 10 backup -> restores state AND safe preferences!
  const restored = await svc.restoreFromCandidate(catalog[2].candidate!);
  assert.equal(restored.restoredDate, '2026-12-10');
  assert.equal(prefs.currency_symbol, 'د.أ');
});

test('missing/trashed storeFolderId recovers cleanly and >100 backups are all listed without truncation', async () => {
  const drive = makeFakeDrivePlugin();
  let state = makeStoreState();
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    sync_device_id: 'dev_1',
    google_drive_connected: true,
    google_drive_email: 'owner@gmail.com',
    google_drive_store_key: 'store_cloud_abc',
    google_drive_store_folder_id: 'fld_trashed_old',
    status: 'active',
  };

  for (let i = 0; i < 120; i += 1) {
    const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    drive.files.set(`drv_p_${i}`, {
      folderId: 'fld_store',
      meta: {
        fileId: `drv_p_${i}`,
        name: `${day}.json`,
        sizeBytes: 1200,
        modifiedTime: `${day}T12:00:00Z`,
      },
      content: '{}',
    });
  }
  drive.setFailListOnce(Object.assign(new Error('HTTP 404 Not Found'), { code: 'folder_missing' }));
  drive.setDuplicateFolderCount(1);

  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 1,
    saveLocalSafetySnapshot: async () => 's.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => true,
  });

  const listed = await svc.listDailyFiles();
  assert.equal(listed.length, 120);
  assert.ok(listed[0].dateKey > listed[119].dateKey);
  assert.equal(drive.foldersCalled.some((c) => c.forceRefresh === true), true);
});

test('partial cloud history is flagged honestly instead of claiming completeness', async () => {
  const drive = makeFakeDrivePlugin();
  let state = makeStoreState();
  let prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud_abc',
    // NO last_cloud_sync_at yet!
    sync_device_id: 'dev_1',
    google_drive_connected: true,
    google_drive_email: 'owner@gmail.com',
    status: 'active',
  };

  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 1,
    saveLocalSafetySnapshot: async () => 's.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    hasCloudAccountLinked: () => true,
    isOnline: () => true,
  });

  const uploaded = await svc.uploadNow({ forceInitial: true });
  assert.equal(uploaded.completenessStatus, 'partial');
  assert.ok(uploaded.completenessWarnings.length > 0);
});

test('all Drive error codes map to clean Arabic messages without HTTP codes or technical jargon', () => {
  const samples = [
    Object.assign(new Error('HTTP 401 Unauthorized'), { code: 'auth_expired' }),
    Object.assign(new Error('HTTP 403 accessNotConfigured'), { code: 'api_disabled' }),
    Object.assign(new Error('HTTP 403 Forbidden'), { code: 'permission_denied' }),
    Object.assign(new Error('HTTP 429 Too Many Requests'), { code: 'rate_limited' }),
    Object.assign(new Error('HTTP 503 Service Unavailable'), { code: 'server_error' }),
    Object.assign(new Error('UnknownHostException'), { code: 'network_error' }),
    new Error('SyntaxError: Unexpected token at JSON.parse (line 1)'),
  ];
  for (const err of samples) {
    const mapped = toUserArabicDriveError(err, 'list');
    assert.ok(/[\u0600-\u06FF]/.test(mapped.message), `Expected Arabic for ${mapped.message}`);
    assert.ok(!/HTTP\s*\d+|401|403|404|429|503|Exception|SyntaxError|JSON\.parse/i.test(mapped.message), `Leaked technical text: ${mapped.message}`);
  }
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

  await assert.rejects(() => svc.uploadNow({ scheduleOnlyIfOffline: true }));
  assert.equal(outbox.filter((e) => e.status === 'pending').length, 7);

  online = true;
  currentDate = new Date('2026-12-27T08:00:00Z');
  drive.setCorruptVerifyOnce(true);
  await assert.rejects(() => svc.uploadNow());
  assert.equal(outbox.filter((e) => e.status === 'pending').length, 7);

  drive.setCorruptVerifyOnce(false);
  const uploaded = await svc.uploadNow();
  assert.match(uploaded.fileName, /^2026-12-27_full-.*\.json\.gz$/);
  assert.equal(uploaded.operationsUploaded, 7);
  assert.equal(outbox.every((e) => e.status === 'sent'), true);
  const todayJson = JSON.parse([...drive.files.values()].find((f) => f.meta.name === uploaded.fileName)!.content);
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

  await svc.uploadNow();
  nowDate = new Date('2026-12-25T12:00:00Z');
  // Simulate a real new day sale so hash deduplication properly uploads a distinct Dec 25 snapshot
  sourceState = {
    ...sourceState,
    sales: [
      ...sourceState.sales,
      { ...sourceState.sales[0], id: 2, total_amount: 1200, paid_amount: 1200, remaining_amount: 0, created_at: '2026-12-25T10:00:00Z', sync_id: 'sale_2' },
    ],
  };
  const dec25 = await svc.uploadNow({ forceFull: true });
  const entry = drive.files.get(dec25.fileId)!;
  const tampered = JSON.parse(entry.content);
  tampered.data.sales[0].total_amount = 999999;
  entry.content = JSON.stringify(tampered);

  const check = await verifyDriveEnvelopeIntegrity(tampered, 1);
  assert.equal(check.valid, false);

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
    products: [{ ...local.products[0], sale_price: 5500 }],
    sales: [
      local.sales[0],
      {
        id: 100,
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
  assert.equal(merged.mergedState.sales.length, 2);
  assert.equal(merged.mergedBalances.totalSalesAmount, 8000);
  assert.equal(merged.skippedDuplicates.sales, 1);
  assert.equal(merged.mergedState.products[0].sale_price, 5000);
  const productConflict = merged.newConflicts.find((c) => c.entity === 'products');
  const saleCollisionConflict = merged.newConflicts.find((c) => c.entity === 'sales');
  assert.ok(productConflict, 'Expected products conflict to be preserved');
  assert.ok(saleCollisionConflict, 'Expected cross-device sales id collision conflict to be logged');
  assert.equal(merged.newConflicts.length, 2);

  const replay = mergeDriveSnapshotsSafely(merged.mergedState, remote, {
    storeId: 1,
    localDeviceId: 'dev_1',
    remoteDeviceId: 'dev_2',
    existingConflicts: merged.conflicts,
  });
  assert.equal(replay.mergedState.sales.length, 2);
  assert.equal(replay.mergedBalances.totalSalesAmount, 8000);

  const resolved = applyConflictResolution(
    merged.mergedState,
    productConflict,
    'remote',
    '2026-12-25T16:10:00.000Z',
  );
  assert.equal(resolved.nextState.products[0].sale_price, 5500);
  assert.equal(resolved.resolvedConflict.status, 'resolved_remote');
});

test('web environment and disconnected state throw distinct Arabic errors instead of no-backups message', async () => {
  const webSvc = createGoogleDriveBackupService({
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
  await assert.rejects(() => webSvc.connect(), /أندرويد/);
  await assert.rejects(() => webSvc.listDailyFiles(), /أندرويد/);
  const status = await webSvc.refreshStatus();
  assert.equal(status.available, false);
  assert.equal(status.connected, false);

  const disconnectedSvc = createGoogleDriveBackupService({
    plugin: makeFakeDrivePlugin().plugin,
    isNativeAvailable: () => true,
    getState: () => makeStoreState(),
    getPrefs: () => ({ user_id: 1, store_id: 1, status: 'active', google_drive_connected: false }),
    savePrefs: () => undefined,
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 0,
    saveLocalSafetySnapshot: async () => 'x.json',
    applyAtomicRestore: async () => undefined,
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
  });
  await assert.rejects(() => disconnectedSvc.listDailyFiles(), /غير مرتبط/);
});

test('restoreFromPickedFile migrates fresh empty phone with different store_id and restores safe preferences including dark_mode without leaking secrets', async () => {
  const base = makeStoreState();
  const sourceState = makeStoreState({
    products: [{ ...base.products[0], store_id: 7 }],
    customers: [{ ...base.customers[0], store_id: 7 }],
    sales: [{ ...base.sales[0], store_id: 7 }],
    returns: [],
    expenses: [{ ...base.expenses![0], store_id: 7 }],
    customer_payments: [{ ...base.customer_payments![0], store_id: 7 }],
    customer_ledger: [],
    drawer_shifts: [],
    drawer_close_reports: [],
  });
  const sourcePrefs: SharedPreferences = {
    user_id: 42,
    store_id: 7,
    status: 'active',
    currency_symbol: 'ر.ي',
    dark_mode: true,
    receipt_footer: 'شكراً لتعاملكم',
    google_drive_email: 'old@example.com',
  };
  const { json } = await buildDriveDailyEnvelope({
    state: sourceState,
    storeId: 7,
    userId: 42,
    deviceId: 'dev_old',
    storeKey: 'store_local_7',
    dateKey: '2026-12-24',
    dayEvents: [],
    lastDeviceSeq: 12,
    isInitialHistoricalSnapshot: true,
    storePreferences: {
      ...extractSafeStorePreferences(sourcePrefs),
      google_drive_email: 'old@example.com',
    } as Partial<SharedPreferences>,
    dataStartDate: '2026-01-01',
    completenessStatus: 'complete',
    now: new Date('2026-12-24T18:00:00Z'),
  });

  const emptyDb = (): DatabaseState => ({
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
    drawer_shifts: [],
    drawer_close_reports: [],
  });

  // Fresh phone after reinstall: store_id defaults to 1 and all tables are empty.
  let freshState = emptyDb();
  let freshPrefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    status: 'active',
    dark_mode: false,
    google_drive_connected: false,
  };
  const svc = createGoogleDriveBackupService({
    isNativeAvailable: () => false,
    getState: () => freshState,
    getPrefs: () => freshPrefs,
    savePrefs: (p) => { freshPrefs = { ...freshPrefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 0,
    saveLocalSafetySnapshot: async () => 'pre_restore_safety.json',
    applyAtomicRestore: async (next) => { freshState = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    now: () => new Date('2026-12-25T10:00:00Z'),
  });

  const result = await svc.restoreFromPickedFile({
    fileName: '2026-12-24.json',
    content: `\uFEFF${json}`,
    sizeBytes: json.length,
  });

  assert.equal(result.fileName, '2026-12-24.json');
  assert.equal(result.restoredDate, '2026-12-24');
  assert.equal(result.restoredStoreId, 7);
  assert.equal(result.darkMode, true);
  assert.equal(freshState.products.length, 1);
  assert.equal(freshState.customers[0].total_debt, 2500);
  assert.equal(freshState.sales[0].total_amount, 5000);
  assert.equal(freshPrefs.store_id, 7);
  assert.equal(freshPrefs.user_id, 42);
  assert.equal(freshPrefs.currency_symbol, 'ر.ي');
  assert.equal(freshPrefs.receipt_footer, 'شكراً لتعاملكم');
  assert.equal(freshPrefs.dark_mode, true);
  assert.equal(freshPrefs.google_drive_email, undefined);
  assert.equal(freshPrefs.google_drive_store_key, 'store_local_7');
});

test('restoreFromPickedFile rejects wrong store_id on non-empty store and rejects corrupt JSON cleanly in Arabic', async () => {
  const existingState = makeStoreState();
  let state = existingState;
  let prefs: SharedPreferences = { user_id: 1, store_id: 1, status: 'active' };
  const svc = createGoogleDriveBackupService({
    isNativeAvailable: () => false,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 0,
    saveLocalSafetySnapshot: async () => 'x.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
  });

  const otherStoreState = makeStoreState({
    products: [{ ...existingState.products[0], store_id: 9 }],
    customers: [{ ...existingState.customers[0], store_id: 9 }],
    sales: [{ ...existingState.sales[0], store_id: 9 }],
    returns: [],
    expenses: [{ ...existingState.expenses![0], store_id: 9 }],
    customer_payments: [{ ...existingState.customer_payments![0], store_id: 9 }],
    customer_ledger: [],
    drawer_shifts: [],
    drawer_close_reports: [],
  });
  const { json: otherJson } = await buildDriveDailyEnvelope({
    state: otherStoreState,
    storeId: 9,
    userId: 9,
    deviceId: 'dev_9',
    storeKey: 'store_local_9',
    dateKey: '2026-12-24',
    dayEvents: [],
    lastDeviceSeq: 3,
    isInitialHistoricalSnapshot: true,
    now: new Date('2026-12-24T12:00:00Z'),
  });

  await assert.rejects(
    () => svc.restoreFromPickedFile({ fileName: '2026-12-24.json', content: otherJson }),
    /لا تخص متجرك/,
  );
  await assert.rejects(
    () => svc.restoreFromPickedFile({ fileName: 'bad.json', content: '{not-valid-json' }),
    /تالف/,
  );
  assert.equal(state.sales.length, 1);
  assert.equal(state.sales[0].store_id, 1);
});

test('restoreFromPickedFile accepts DailySyncFileDocument format and pickAndRestoreFromDrive handles cancel cleanly', async () => {
  const sourceState = makeStoreState();
  const { json: driveJson } = await buildDriveDailyEnvelope({
    state: sourceState,
    storeId: 1,
    userId: 1,
    deviceId: 'dev_1',
    storeKey: 'store_local_1',
    dateKey: '2026-12-24',
    dayEvents: [],
    lastDeviceSeq: 5,
    isInitialHistoricalSnapshot: true,
    now: new Date('2026-12-24T12:00:00Z'),
  });
  const dailyDoc = {
    schemaVersion: 1,
    storeId: 1,
    dateKey: '2026-12-24',
    data: sourceState,
    storePreferences: { currency_symbol: 'ر.س', dark_mode: true },
  };

  const emptyDb = (): DatabaseState => ({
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
    drawer_shifts: [],
    drawer_close_reports: [],
  });

  let state = emptyDb();
  let prefs: SharedPreferences = { user_id: 1, store_id: 1, status: 'active' };
  const fake = makeFakeDrivePlugin();
  let mode: 'cancel' | 'ok' = 'cancel';
  fake.plugin.pickBackupFileFromDrive = async () => {
    if (mode === 'cancel') {
      throw new Error('USER_CANCELLED');
    }
    return {
      fileName: '2026-12-24.json',
      sizeBytes: driveJson.length,
      content: driveJson,
    };
  };

  const svc = createGoogleDriveBackupService({
    plugin: fake.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 0,
    saveLocalSafetySnapshot: async () => 'x.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
  });

  // Cancel path throws clean cancelled error without mutating state.
  await assert.rejects(
    () => svc.pickAndRestoreFromDrive(),
    (err: unknown) => toUserArabicDriveError(err, 'restore').kind === 'cancelled',
  );
  assert.equal(state.sales.length, 0);

  // Success path via native Drive picker restores full data.
  mode = 'ok';
  const pickedResult = await svc.pickAndRestoreFromDrive();
  assert.equal(pickedResult.counts.sales, 1);
  assert.equal(state.sales.length, 1);

  // Legacy/simple daily document without envelopeSha256 also restores cleanly.
  state = emptyDb();
  const dailyResult = await svc.restoreFromPickedFile({
    fileName: '2026-12-24.json',
    content: JSON.stringify(dailyDoc),
  });
  assert.equal(dailyResult.counts.products, 1);
  assert.equal(state.products.length, 1);
  assert.equal(prefs.currency_symbol, 'ر.س');
  assert.equal(prefs.dark_mode, true);
});

