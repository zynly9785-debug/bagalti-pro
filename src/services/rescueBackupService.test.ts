import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  buildAndVerifyRescueBackupPayload,
  buildRescueBackupFileName,
  createAndSaveRescueBackup,
  extractSafeOperationalPreferences,
  inspectRescueBackupPayload,
  pickBackupFileViaSaf,
  shareVerifiedRescueBackup,
  translateRescueBackupError,
  type LocalBackupSafPluginInterface,
} from './rescueBackupService.ts';
import {
  ALL_BACKUP_COLLECTIONS,
  computeSha256Hex,
  executeSafeRestore,
} from './backupIntegrity.ts';
import { mergeSanitizedRestoreState } from './dailyLocalSyncService.ts';
import { APP_VERSION } from '../utils/appRules.ts';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';

function makePrefs(overrides?: Partial<SharedPreferences>): SharedPreferences {
  return {
    is_logged_in: true,
    user_id: 1,
    store_id: 1,
    cloud_store_id: 'cloud-store-abc-123',
    sync_device_id: 'device-01',
    current_pin: '9988',
    offline_password_hash: 'secret-scrypt-hash-do-not-export',
    currency_symbol: 'ر.ي',
    receipt_width_mm: 58,
    receipt_footer: 'شكراً لزيارتكم',
    thermal_printer: 'POS-58',
    thermal_printer_address: 'AA:BB:CC:DD:EE:FF',
    barcode_source: 'camera',
    vat_enabled: false,
    ...overrides,
  } as SharedPreferences;
}

function makeRichState(storeId = 1, productCount = 3, saleCount = 2): DatabaseState {
  const products = Array.from({ length: productCount }, (_, i) => ({
    id: 100 + i,
    store_id: storeId,
    name: `صنف تجريبي ${i + 1}`,
    barcode: `6281000${i}`,
    unit_type: 'قطعة' as const,
    cost_price: 500 + i * 50,
    sale_price: 700 + i * 50,
    quantity: 20 + i,
    min_stock: 3,
    is_active: 1,
  }));

  const customers = [
    {
      id: 20,
      store_id: storeId,
      name: 'خالد سعيد',
      phone: '775551122',
      total_debt: 1400,
    },
  ];

  const sales = Array.from({ length: saleCount }, (_, i) => ({
    id: 300 + i,
    store_id: storeId,
    customer_id: 20,
    total_amount: 1400,
    paid_amount: i === 0 ? 0 : 1400,
    remaining_amount: i === 0 ? 1400 : 0,
    payment_type: (i === 0 ? 'آجل' : 'نقدي') as 'آجل' | 'نقدي',
    created_at: `2026-12-20 10:${String(i % 60).padStart(2, '0')}:00`,
  }));

  const sale_items = sales.map((s, i) => ({
    id: 400 + i,
    sale_id: s.id,
    product_id: products[0]?.id ?? 100,
    qty: 2,
    price: 700,
  }));

  return {
    users: [
      {
        id: storeId,
        store_name: `بقالة النور ${storeId}`,
        owner_name: 'محمد أحمد',
        phone: `77100000${storeId}`,
        password: 'SUPER_SECRET_PASSWORD_123',
        pin_code: '4321',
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
    products,
    customers,
    sales,
    sale_items,
    returns: [],
    subscription_packages: [],
    parked_sales: [],
    expenses: [
      {
        id: 60,
        store_id: storeId,
        category: 'كهرباء',
        amount: 500,
        date: '2026-12-20',
      },
    ],
    customer_payments: [],
    customer_ledger: [],
    customer_credit_transactions: [],
    customer_payment_plans: [],
    customer_communications: [],
    customer_merge_records: [],
    drawer_shifts: [
      {
        id: 70,
        store_id: storeId,
        opened_at: '2026-12-20T08:00:00.000Z',
        opening_balance: 5000,
        status: 'open',
      },
    ],
    quick_products: [],
    share_outbox: [],
    store_notifications: [],
    drawer_close_reports: [],
    sync_tombstones: [],
  } as unknown as DatabaseState;
}

function makeEmptyState(storeId = 1): DatabaseState {
  const empty: Record<string, unknown[]> = {};
  for (const key of ALL_BACKUP_COLLECTIONS) empty[key] = [];
  empty.users = [
    {
      id: storeId,
      store_name: 'متجر جديد فارغ',
      owner_name: 'تاجر',
      phone: '770000001',
      password: '',
      pin_code: '',
      role: 'merchant',
      status: 'active',
      subscription_start: 1700000000000,
      subscription_end: 1900000000000,
      created_at: '2026-12-20T00:00:00.000Z',
    },
  ];
  return empty as unknown as DatabaseState;
}

function makeMockSafPlugin(overrides?: Partial<LocalBackupSafPluginInterface>): LocalBackupSafPluginInterface {
  return {
    async saveBackupFile(options) {
      const content = options.content || '';
      const sizeBytes = new TextEncoder().encode(content).byteLength;
      const fileSha256 = await computeSha256Hex(content);
      return {
        saved: true,
        verified: true,
        uri: 'content://com.android.externalstorage.documents/document/primary%3ADownload%2F' + options.fileName,
        displayName: options.fileName,
        sizeBytes,
        fileSha256,
      };
    },
    async pickBackupFile() {
      return { picked: false, cancelled: true };
    },
    async getAppSigningInfo() {
      return {
        packageName: 'com.baqalatypro.pos',
        versionName: APP_VERSION,
        versionCode: 124,
        sha1: 'AA:BB',
        sha256: 'CC:DD',
      };
    },
    ...overrides,
  };
}

test('buildRescueBackupFileName follows exact BaqalatiPro_Rescue_Backup_YYYY-MM-DD.json format', () => {
  const name = buildRescueBackupFileName(new Date('2027-01-05T14:30:00.000Z'));
  assert.match(name, /^BaqalatiPro_Rescue_Backup_\d{4}-\d{2}-\d{2}\.json$/);
});

test('buildAndVerifyRescueBackupPayload exports all 21 collections, excludes secrets, and verifies SHA-256', async () => {
  const state = makeRichState(1, 5, 4);
  const prefs = makePrefs();
  const built = await buildAndVerifyRescueBackupPayload({
    storeId: 1,
    deps: {
      getState: () => state,
      getPrefs: () => prefs,
      now: () => new Date('2027-01-01T12:00:00.000Z'),
    },
  });

  assert.equal(built.envelope.appVersion, APP_VERSION);
  assert.equal(built.envelope.backupKind, 'rescue_transition');
  assert.equal(built.envelope.schemaVersion, 3);
  assert.equal(built.envelope.cloud_store_id, 'cloud-store-abc-123');
  assert.equal(Object.keys(built.envelope.allCollectionCounts).length, ALL_BACKUP_COLLECTIONS.length);
  assert.equal(built.envelope.allCollectionCounts.products, 5);
  assert.equal(built.envelope.allCollectionCounts.sales, 4);
  assert.equal(built.envelope.allCollectionCounts.expenses, 1);
  assert.equal(built.envelope.allCollectionCounts.drawer_shifts, 1);

  // Verify credentials/secrets are completely excluded
  assert.equal(built.jsonContent.includes('SUPER_SECRET_PASSWORD_123'), false);
  assert.equal(built.jsonContent.includes('4321'), false);
  assert.equal(built.jsonContent.includes('9988'), false);
  assert.equal(built.jsonContent.includes('secret-scrypt-hash-do-not-export'), false);
  assert.equal('current_pin' in built.envelope.preferences, false);
  assert.equal('offline_password_hash' in built.envelope.preferences, false);
  assert.equal(built.envelope.preferences.receipt_footer, 'شكراً لزيارتكم');
  assert.equal(built.envelope.preferences.thermal_printer, 'POS-58');
  assert.equal(built.fileSha256, await computeSha256Hex(built.jsonContent));
});

test('extractSafeOperationalPreferences drops arbitrary sensitive keys', () => {
  const safe = extractSafeOperationalPreferences({
    currency_symbol: 'ر.س',
    current_pin: '1111',
    offline_password_hash: 'hash',
    cloud_store_id: 'cloud-1',
    barcode_source: 'external',
  } as Partial<SharedPreferences>);
  assert.equal(safe.currency_symbol, 'ر.س');
  assert.equal(safe.barcode_source, 'external');
  assert.equal('current_pin' in safe, false);
  assert.equal('offline_password_hash' in safe, false);
});

test('handles large store and empty store rescue backups cleanly', async () => {
  const large = makeRichState(1, 250, 120);
  const largeBuilt = await buildAndVerifyRescueBackupPayload({
    storeId: 1,
    deps: { getState: () => large, getPrefs: () => makePrefs() },
  });
  assert.equal(largeBuilt.envelope.allCollectionCounts.products, 250);
  assert.equal(largeBuilt.envelope.allCollectionCounts.sales, 120);

  const empty = makeEmptyState(1);
  const emptyBuilt = await buildAndVerifyRescueBackupPayload({
    storeId: 1,
    deps: { getState: () => empty, getPrefs: () => makePrefs() },
  });
  assert.equal(emptyBuilt.envelope.allCollectionCounts.products, 0);
  assert.equal(emptyBuilt.envelope.allCollectionCounts.users, 1);
  assert.ok(emptyBuilt.sizeBytes > 0);
});

test('Android SAF save verifies success, handles cancel, storage full, SHA mismatch, and empty writes', async () => {
  const state = makeRichState(1);
  const prefs = makePrefs();

  const okRes = await createAndSaveRescueBackup({
    storeId: 1,
    deps: { isNative: true, plugin: makeMockSafPlugin(), getState: () => state, getPrefs: () => prefs },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.verified, true);
  assert.equal(okRes.mode, 'android_saf');

  const cancelRes = await createAndSaveRescueBackup({
    storeId: 1,
    deps: {
      isNative: true,
      plugin: makeMockSafPlugin({
        saveBackupFile: async () => ({ saved: false, cancelled: true, verified: false }),
      }),
      getState: () => state,
      getPrefs: () => prefs,
    },
  });
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.verified, false);

  await assert.rejects(
    () =>
      createAndSaveRescueBackup({
        storeId: 1,
        deps: {
          isNative: true,
          plugin: makeMockSafPlugin({
            saveBackupFile: async (o) => ({
              saved: true,
              verified: true,
              sizeBytes: 120,
              displayName: o.fileName,
              fileSha256: 'deadbeef'.repeat(8),
            }),
          }),
          getState: () => state,
          getPrefs: () => prefs,
        },
      }),
    /عدم تطابق بصمة الملف/,
  );

  await assert.rejects(
    () =>
      createAndSaveRescueBackup({
        storeId: 1,
        deps: {
          isNative: true,
          plugin: makeMockSafPlugin({
            saveBackupFile: async () => ({ saved: true, verified: true, sizeBytes: 0 }),
          }),
          getState: () => state,
          getPrefs: () => prefs,
        },
      }),
    /لم يتم تأكيد حفظ بياناتك/,
  );

  assert.match(translateRescueBackupError(new Error('STORAGE_FULL: ENOSPC')), /ممتلئة/);
  assert.match(translateRescueBackupError(new Error('PERMISSION_DENIED')), /تعذر الوصول/);
});

test('shareVerifiedRescueBackup exports verified payload via share handler', async () => {
  let capturedFile = '';
  let capturedContent = '';
  const res = await shareVerifiedRescueBackup({
    storeId: 1,
    deps: {
      isNative: true,
      getState: () => makeRichState(1),
      getPrefs: () => makePrefs(),
      shareNativeFile: async ({ fileName, content }) => {
        capturedFile = fileName;
        capturedContent = content;
      },
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'share_sheet');
  assert.equal(capturedFile, res.fileName);
  assert.equal(await computeSha256Hex(capturedContent), res.fileSha256);
});

test('pickBackupFileViaSaf supports JSON, ZIP, cancel, and rejects corrupt ZIP', async () => {
  const validBuilt = await buildAndVerifyRescueBackupPayload({
    storeId: 1,
    deps: { getState: () => makeRichState(1), getPrefs: () => makePrefs() },
  });

  const jsonPicked = await pickBackupFileViaSaf({
    isNative: true,
    plugin: makeMockSafPlugin({
      pickBackupFile: async () => ({
        picked: true,
        displayName: 'rescue.json',
        isZip: false,
        contentText: validBuilt.jsonContent,
      }),
    }),
  });
  assert.equal(jsonPicked.cancelled, false);
  assert.equal(jsonPicked.fileName, 'rescue.json');

  const zip = new JSZip();
  zip.file('grocery_pos_database.json', validBuilt.jsonContent);
  const b64 = await zip.generateAsync({ type: 'base64' });
  const zipPicked = await pickBackupFileViaSaf({
    isNative: true,
    plugin: makeMockSafPlugin({
      pickBackupFile: async () => ({
        picked: true,
        displayName: 'backup.zip',
        isZip: true,
        base64: b64,
      }),
    }),
  });
  assert.equal(zipPicked.cancelled, false);
  assert.equal(zipPicked.fileName, 'backup.zip');

  const badZip = new JSZip();
  badZip.file('wrong.txt', 'hello');
  const badB64 = await badZip.generateAsync({ type: 'base64' });
  await assert.rejects(
    () =>
      pickBackupFileViaSaf({
        isNative: true,
        plugin: makeMockSafPlugin({
          pickBackupFile: async () => ({
            picked: true,
            displayName: 'bad.zip',
            isZip: true,
            base64: badB64,
          }),
        }),
      }),
    /لا يحتوي على قاعدة بيانات صالحة/,
  );
});

test('inspectRescueBackupPayload validates good, tampered, wrong-store, newer-schema, and legacy payloads', async () => {
  const built = await buildAndVerifyRescueBackupPayload({
    storeId: 1,
    deps: { getState: () => makeRichState(1), getPrefs: () => makePrefs() },
  });

  // Valid
  const ok = await inspectRescueBackupPayload({
    rawPayload: JSON.parse(built.jsonContent),
    fileName: built.fileName,
    expectedStoreId: 1,
    expectedCloudStoreId: 'cloud-store-abc-123',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.sha256Verified, true);
  assert.equal(ok.storeMismatch, false);
  assert.equal(ok.counts?.products, 3);
  assert.equal(ok.counts?.sales, 2);

  // Tampered data breaks SHA-256
  const tampered = JSON.parse(built.jsonContent);
  tampered.data.products[0].sale_price = 999999;
  const tamperedPreview = await inspectRescueBackupPayload({
    rawPayload: tampered,
    fileName: 'tampered.json',
    expectedStoreId: 1,
  });
  assert.equal(tamperedPreview.valid, false);
  assert.equal(tamperedPreview.sha256Verified, false);

  // Store mismatch
  const wrongStore = await inspectRescueBackupPayload({
    rawPayload: JSON.parse(built.jsonContent),
    fileName: built.fileName,
    expectedStoreId: 2,
    expectedCloudStoreId: 'other-cloud-id',
  });
  assert.equal(wrongStore.valid, false);
  assert.equal(wrongStore.storeMismatch, true);

  // Newer unsupported schemaVersion
  const newerSchema = JSON.parse(built.jsonContent);
  newerSchema.schemaVersion = 99;
  const newerPreview = await inspectRescueBackupPayload({
    rawPayload: newerSchema,
    fileName: 'future.json',
    expectedStoreId: 1,
  });
  assert.equal(newerPreview.valid, false);
  assert.ok(newerPreview.errors.some((e) => e.includes('99') || e.includes('غير مدعوم')));

  // Legacy v1 raw state (no envelope/sha256/schemaVersion)
  const legacyPreview = await inspectRescueBackupPayload({
    rawPayload: makeRichState(1, 2, 1),
    fileName: 'legacy.json',
    expectedStoreId: 1,
  });
  assert.equal(legacyPreview.valid, true);
  assert.equal(legacyPreview.sha256Verified, false);
  assert.equal(legacyPreview.counts?.products, 2);
});

test('executeSafeRestore restores without duplicates and rolls back on failure', async () => {
  const sourceState = makeRichState(1, 4, 3);
  const built = await buildAndVerifyRescueBackupPayload({
    storeId: 1,
    deps: { getState: () => sourceState, getPrefs: () => makePrefs() },
  });

  let active = makeEmptyState(1);
  let snapshotSaved = false;
  await executeSafeRestore({
    rawPayload: JSON.parse(built.jsonContent),
    expectedStoreId: 1,
    verifyOptions: { allowLegacyWithoutSchemaVersion: true, allowOrphanHistoricalRefs: true, allowDuplicateQuickProducts: true },
    getCurrentState: () => active,
    mergeState: (snap, cand) => mergeSanitizedRestoreState(snap, cand),
    saveSafetySnapshot: async () => {
      snapshotSaved = true;
      return 'safety-snap-1';
    },
    applyAtomicRestore: (next) => {
      active = next;
    },
    rollbackAtomicRestore: (prev) => {
      active = prev;
    },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
  });
  assert.equal(snapshotSaved, true);
  assert.equal(active.products.length, 4);
  assert.equal(active.sales.length, 3);

  // Rollback if atomic apply corrupts state mid-flight
  const before = makeRichState(1, 2, 1);
  let dbState = before;
  await assert.rejects(() =>
    executeSafeRestore({
      rawPayload: JSON.parse(built.jsonContent),
      expectedStoreId: 1,
      verifyOptions: { allowLegacyWithoutSchemaVersion: true, allowOrphanHistoricalRefs: true, allowDuplicateQuickProducts: true },
      getCurrentState: () => dbState,
      mergeState: (snap, cand) => mergeSanitizedRestoreState(snap, cand),
      saveSafetySnapshot: async () => 'safety-snap-2',
      applyAtomicRestore: (next) => {
        dbState = { ...next, products: [] };
      },
      rollbackAtomicRestore: (prev) => {
        dbState = prev;
      },
      setWritesPaused: () => undefined,
      setSyncPaused: () => undefined,
    }),
  );
  assert.equal(dbState.products.length, 2);
});

test('transitional update-config.json stays compatible (configVersion=1) and keeps forceUpdate DISABLED', () => {
  const cfgPath = path.resolve(process.cwd(), 'download-page/update-config.json');
  const verPath = path.resolve(process.cwd(), 'version.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const ver = JSON.parse(fs.readFileSync(verPath, 'utf8'));

  assert.equal(cfg.configVersion, 1);
  assert.equal(cfg.forceUpdate, false);
  assert.equal(cfg.latestVersionCode, ver.versionCode);
  assert.equal(ver.versionName, APP_VERSION);
  assert.equal(cfg.downloadUrl, 'https://github.com/zynly9785-debug/bagalti-pro/releases/latest/download/baqalaty.apk');
});
