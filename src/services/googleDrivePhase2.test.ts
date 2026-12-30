import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';
import {
  compressAndVerifyJsonBackup,
  decodeBackupPayloadToJson,
  bytesToBase64,
  isGzipBytes,
} from '../utils/backupCompression.ts';
import {
  buildIncrementalDeltaEnvelope,
  reconstructStateFromIncremental,
} from '../utils/backupIncremental.ts';
import {
  buildDriveBackupFileName,
  computeSafeDriveRetentionPlan,
  sanitizeDeviceTag,
} from '../utils/backupRetention.ts';
import {
  buildDriveDailyEnvelope,
  createGoogleDriveBackupService,
  verifyDriveEnvelopeIntegrity,
} from './googleDriveBackupService.ts';
import {
  computeSha256Hex,
  canonicalizeForChecksum,
} from './backupIntegrity.ts';
import type { GoogleDriveBackupPluginInterface, NativeDriveFileInfo } from './googleDrivePlugin.ts';

function buildRealisticStoreState(opts: {
  productsCount?: number;
  customersCount?: number;
  salesCount?: number;
  extraSales?: number;
  baseDay?: number;
} = {}): DatabaseState {
  const productsCount = opts.productsCount ?? 120;
  const customersCount = opts.customersCount ?? 40;
  const salesCount = (opts.salesCount ?? 300) + (opts.extraSales ?? 0);
  const baseDay = opts.baseDay ?? 1;

  const products = Array.from({ length: productsCount }, (_, i) => ({
    id: i + 1,
    store_id: 1,
    name: `صنف غذائي رقم ${i + 1} - سكر/أرز/زيت/حليب`,
    barcode: `62810000${String(i + 1).padStart(5, '0')}`,
    cost_price: 500 + (i % 10) * 50,
    sale_price: 650 + (i % 10) * 75,
    quantity: 40 + (i % 25),
    min_stock: 5,
    unit: 'حبة',
    expiry_date: '2027-06-30',
    sync_id: `prod_${i + 1}`,
  }));

  const customers = Array.from({ length: customersCount }, (_, i) => ({
    id: i + 1,
    store_id: 1,
    name: `العميل أحمد محمد علي رقم ${i + 1}`,
    phone: `77000${String(i + 1).padStart(4, '0')}`,
    total_debt: (i % 5) * 1500,
    opening_balance: 0,
    credit_limit: 50000,
    registered_at: '2026-01-10T08:00:00Z',
    sync_id: `cust_${i + 1}`,
  }));

  const sales = Array.from({ length: salesCount }, (_, i) => {
    const dayOffset = Math.floor(i / 25) % 28;
    const day = String(((baseDay + dayOffset - 1) % 28) + 1).padStart(2, '0');
    const isCredit = i % 6 === 0;
    const total = 1500 + (i % 7) * 350;
    return {
      id: i + 1,
      store_id: 1,
      customer_id: isCredit ? (i % customersCount) + 1 : null,
      total_amount: total,
      paid_amount: isCredit ? 500 : total,
      remaining_amount: isCredit ? total - 500 : 0,
      discount_amount: 0,
      payment_type: isCredit ? 'credit' : 'cash',
      created_at: `2026-11-${day}T10:${String(i % 60).padStart(2, '0')}:00Z`,
      sync_id: `sale_${i + 1}`,
    };
  });

  const sale_items = sales.flatMap((s, i) => [
    {
      id: i * 2 + 1,
      sale_id: s.id,
      product_id: (i % productsCount) + 1,
      product_name: products[i % productsCount].name,
      qty: 2,
      price: products[i % productsCount].sale_price,
      cost_price: products[i % productsCount].cost_price,
      total: products[i % productsCount].sale_price * 2,
      sync_id: `si_${i * 2 + 1}`,
    },
    {
      id: i * 2 + 2,
      sale_id: s.id,
      product_id: ((i + 3) % productsCount) + 1,
      product_name: products[(i + 3) % productsCount].name,
      qty: 1,
      price: products[(i + 3) % productsCount].sale_price,
      cost_price: products[(i + 3) % productsCount].cost_price,
      total: products[(i + 3) % productsCount].sale_price,
      sync_id: `si_${i * 2 + 2}`,
    },
  ]);

  return {
    users: [{
      id: 1,
      store_id: 1,
      store_name: 'بقالة الخير النموذجية',
      phone: '777123456',
      password: '',
      role: 'store',
      status: 'active',
      created_at: '2026-01-01T00:00:00Z',
    }] as unknown as DatabaseState['users'],
    products: products as unknown as DatabaseState['products'],
    customers: customers as unknown as DatabaseState['customers'],
    sales: sales as unknown as DatabaseState['sales'],
    sale_items: sale_items as unknown as DatabaseState['sale_items'],
    returns: [],
    subscription_packages: [],
    parked_sales: [],
    expenses: [
      { id: 1, store_id: 1, title: 'كهرباء', amount: 12000, date: '2026-11-15', created_at: '2026-11-15T12:00:00Z', sync_id: 'exp_1' },
    ] as unknown as DatabaseState['expenses'],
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

function makeMemoryDrivePlugin(initial?: { failQuota?: boolean }) {
  let seq = 1;
  let failQuota = Boolean(initial?.failQuota);
  const store = new Map<string, { meta: NativeDriveFileInfo; rawBytes: Uint8Array; text: string }>();

  const plugin: GoogleDriveBackupPluginInterface = {
    getStatus: async () => ({
      available: true,
      connected: true,
      email: 'owner@gmail.com',
      storeKey: 'store_local_1',
      rootFolderId: 'fld_root',
      backupsFolderId: 'fld_backups',
      storeFolderId: 'fld_store',
      lastBackgroundSyncAt: null,
      lastBackgroundError: null,
      needsInteractiveAuth: false,
    }),
    connect: async () => ({
      available: true,
      connected: true,
      email: 'owner@gmail.com',
      storeKey: 'store_local_1',
      rootFolderId: 'fld_root',
      backupsFolderId: 'fld_backups',
      storeFolderId: 'fld_store',
      lastBackgroundSyncAt: null,
      lastBackgroundError: null,
      needsInteractiveAuth: false,
    }),
    disconnect: async () => ({ disconnected: true }),
    ensureFolders: async ({ storeKey }) => ({
      rootFolderId: 'fld_root',
      backupsFolderId: 'fld_backups',
      storeFolderId: 'fld_store',
      resolvedStoreKey: storeKey,
      duplicateFolderCount: 0,
      alternateStoreFolders: [],
    }),
    uploadSnapshotAtomic: async ({ fileName, content, base64, encoding, sha256, appProperties }) => {
      if (failQuota) {
        throw Object.assign(new Error('storageQuotaExceeded'), { code: 'quota_exceeded' });
      }
      const existing = [...store.values()].find((v) => v.meta.name === fileName);
      const fileId = existing ? existing.meta.fileId : `f_${seq++}`;
      const rawBytes = encoding === 'gzip' && base64
        ? new Uint8Array(Buffer.from(base64, 'base64'))
        : new TextEncoder().encode(content || '');
      const decoded = await decodeBackupPayloadToJson({ bytes: rawBytes, fileName });
      const meta: NativeDriveFileInfo = {
        fileId,
        name: fileName,
        sizeBytes: rawBytes.byteLength,
        modifiedTime: new Date().toISOString(),
        sha256Checksum: sha256,
        appProperties,
      };
      store.set(fileId, { meta, rawBytes, text: decoded.json });
      return { ...meta, verified: true, verifiedSha256: sha256, compressed: encoding === 'gzip' };
    },
    listFiles: async () => ({
      files: [...store.values()].map((v) => v.meta),
      folderValid: true,
      nextPageChecked: true,
    }),
    downloadFile: async ({ fileId }) => {
      const entry = store.get(fileId);
      if (!entry) throw Object.assign(new Error('not found'), { code: 'file_missing' });
      return {
        content: entry.text,
        sizeBytes: entry.rawBytes.byteLength,
        wasCompressed: isGzipBytes(entry.rawBytes),
        name: entry.meta.name,
      };
    },
    deleteFile: async ({ fileId }) => {
      store.delete(fileId);
      return { deleted: true, fileId };
    },
    stageAndScheduleBackgroundSync: async () => ({ scheduled: true, workId: 'wk_1' }),
    recordDiagnostic: async () => plugin.getStatus(),
  };

  return {
    plugin,
    store,
    setFailQuota: (v: boolean) => { failQuota = v; },
  };
}

test('P0 regression: Build #84 backup with Arabic parked_sales time, slash expiry_date, and deleted catalog product restores cleanly with warnings', async () => {
  const state = buildRealisticStoreState({ productsCount: 5, customersCount: 3, salesCount: 3 });
  state.parked_sales = [{
    id: 'PARK_1',
    store_id: 1,
    cart: [],
    customer_id: null,
    discount: 0,
    created_at: '٠٢:٤٥ م',
  }] as unknown as DatabaseState['parked_sales'];
  (state.products[0] as unknown as Record<string, unknown>).expiry_date = '25/12/2027';
  (state.sale_items[0] as unknown as Record<string, unknown>).product_id = 99999; // deleted old product

  const { envelope, json } = await buildDriveDailyEnvelope({
    state,
    storeId: 1,
    userId: 1,
    deviceId: 'dev_legacy_84',
    storeKey: 'store_local_1',
    dateKey: '2026-12-25',
    dayEvents: [],
    lastDeviceSeq: 10,
    isInitialHistoricalSnapshot: true,
    storePreferences: { dark_mode: true, currency_symbol: 'ر.ي', thermal_printer: 'XP-58', thermal_printer_address: 'AA:BB:CC:11:22:33' },
  });

  const check = await verifyDriveEnvelopeIntegrity(envelope, 1);
  assert.equal(check.valid, true, `Expected valid legacy Build #84 envelope, got errors: ${check.errors.join(' | ')}`);
  assert.ok(check.warnings.length >= 2, 'Should record warnings for localized time and deleted product ref');

  // Also test full restore through GZIP file onto a completely fresh empty device!
  const compressed = await compressAndVerifyJsonBackup(json);
  assert.equal(compressed.encoding, 'gzip');
  assert.equal(compressed.stats.verified, true);

  let freshState: DatabaseState = {
    users: [], products: [], customers: [], sales: [], sale_items: [],
    returns: [], subscription_packages: [], expenses: [], customer_payments: [], customer_ledger: [],
  };
  let freshPrefs: SharedPreferences = { store_id: 1, user_id: 1, status: 'active' };
  const drive = makeMemoryDrivePlugin();
  const svc = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => freshState,
    getPrefs: () => freshPrefs,
    savePrefs: (p) => { freshPrefs = { ...freshPrefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 0,
    saveLocalSafetySnapshot: async () => 'safety.json',
    applyAtomicRestore: async (next) => { freshState = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => true,
  });

  const restored = await svc.restoreFromPickedFile({
    fileName: '2026-12-25_full-dev1.json.gz',
    content: '',
    base64: compressed.base64,
    sizeBytes: compressed.stats.compressedBytes,
  });
  assert.equal(restored.counts.products, 5);
  assert.equal(restored.counts.sales, 3);
  assert.equal(freshPrefs.dark_mode, true);
  assert.equal(freshPrefs.thermal_printer, 'XP-58');
  assert.equal(freshPrefs.thermal_printer_address, 'AA:BB:CC:11:22:33');
});

test('Incremental backup reconstruction verifies exact state, deletions, IDs, balances, and rejects tampering or missing base', async () => {
  const baseState = buildRealisticStoreState({ productsCount: 20, customersCount: 10, salesCount: 50 });
  const baseSha = await computeSha256Hex(canonicalizeForChecksum(baseState));
  const nextState: DatabaseState = JSON.parse(JSON.stringify(baseState));
  // Add 3 new sales, update 1 product qty, delete 1 expense
  const newSale = { ...nextState.sales[0], id: 51, total_amount: 4000, paid_amount: 4000, remaining_amount: 0, sync_id: 'sale_51' };
  nextState.sales.push(newSale);
  nextState.products[0].quantity = 12;
  nextState.expenses = [];

  const { envelope: delta } = await buildIncrementalDeltaEnvelope({
    baseState,
    currentState: nextState,
    storeId: 1,
    userId: 1,
    deviceId: 'dev_1',
    storeKey: 'store_local_1',
    dateKey: '2026-12-26',
    baseSnapshotId: 'f_base',
    baseSnapshotFileName: '2026-12-25_full-dev1.json.gz',
    baseSnapshotSha256: baseSha,
    chainIndex: 1,
    lastDeviceSeq: 55,
    dayOperations: [],
  });

  const rebuilt = await reconstructStateFromIncremental({ baseState, baseSha256: baseSha, delta });
  assert.equal(rebuilt.ok, true);
  if (rebuilt.ok) {
    assert.equal(rebuilt.state.sales.length, 51);
    assert.equal(rebuilt.state.products[0].quantity, 12);
    assert.equal(rebuilt.state.expenses?.length, 0);
    assert.equal(rebuilt.balances.totalSalesAmount, delta.expectedBalances.totalSalesAmount);
  }

  // Tamper delta -> MUST fail safely!
  const tamperedDelta = JSON.parse(JSON.stringify(delta));
  tamperedDelta.changedCollections.sales.upserted[0].total_amount = 999999;
  const tamperedRes = await reconstructStateFromIncremental({ baseState, baseSha256: baseSha, delta: tamperedDelta });
  assert.equal(tamperedRes.ok, false);
  if (!tamperedRes.ok) assert.equal(tamperedRes.reasonCode, 'outer_hash_mismatch');

  // Wrong base hash -> MUST fail safely!
  const wrongBaseRes = await reconstructStateFromIncremental({ baseState, baseSha256: 'a'.repeat(64), delta });
  assert.equal(wrongBaseRes.ok, false);
  if (!wrongBaseRes.ok) assert.equal(wrongBaseRes.reasonCode, 'base_hash_mismatch');
});

test('Safe retention pruning protects newest backup, 4 full checkpoints, and transitive incremental base dependencies', () => {
  const files = [];
  // 45 days: day 1..45 with a full checkpoint on day 1, 10, 20, 30, 40 and incrementals in between
  for (let d = 1; d <= 45; d++) {
    const dateKey = `2026-${d <= 30 ? '11' : '12'}-${String(d <= 30 ? d : d - 30).padStart(2, '0')}`;
    const isFull = d === 1 || d % 10 === 0;
    const baseDay = d < 10 ? 1 : Math.floor(d / 10) * 10;
    const baseDate = `2026-${baseDay <= 30 ? '11' : '12'}-${String(baseDay <= 30 ? baseDay : baseDay - 30).padStart(2, '0')}`;
    files.push({
      fileId: `f_${d}`,
      name: buildDriveBackupFileName({ dateKey, backupKind: isFull ? 'full' : 'incremental', deviceTag: 'abc1', compressed: true }),
      dateKey,
      sizeBytes: isFull ? 20000 : 2000,
      modifiedTime: `${dateKey}T12:00:00Z`,
      backupKind: (isFull ? 'full' : 'incremental') as 'full' | 'incremental',
      baseSnapshotFileName: isFull ? null : buildDriveBackupFileName({ dateKey: baseDate, backupKind: 'full', deviceTag: 'abc1', compressed: true }),
      baseSnapshotId: isFull ? null : `f_${baseDay}`,
      isHealthy: true,
    });
  }

  // Busy guard -> zero deletions
  const busyPlan = computeSafeDriveRetentionPlan({ files, newlyUploadedFileId: 'f_45', isBusy: true });
  assert.equal(busyPlan.pruneFiles.length, 0);

  // Normal safe plan: keeps 30 recent daily + full day 10 (referenced by kept day 16..19!) + 4 full checkpoints
  const plan = computeSafeDriveRetentionPlan({ files, newlyUploadedFileId: 'f_45', dailyRetainCount: 30, fullCheckpointRetainCount: 4 });
  assert.ok(plan.keepFileIds.includes('f_45'));
  assert.ok(plan.keepFileIds.includes('f_10'), 'Day 10 base checkpoint MUST be protected because retained incrementals depend on it');
  assert.ok(plan.pruneFiles.some((f) => f.fileId === 'f_1'), 'Oldest unreferenced day 1 full backup can be pruned');
  assert.ok(plan.pruneFiles.some((f) => f.fileId === 'f_2'), 'Old unreferenced day 2 incremental can be pruned');
});

test('Multi-device filenames never collide, dedup skips identical uploads, and quota_exceeded is clearly reported', async () => {
  const drive = makeMemoryDrivePlugin();
  let state = buildRealisticStoreState({ productsCount: 10, customersCount: 5, salesCount: 10 });
  const cache = new Map<string, DatabaseState>();
  let prefs: SharedPreferences = {
    store_id: 1,
    user_id: 1,
    sync_device_id: 'phone_alpha_1111',
    google_drive_connected: true,
    google_drive_email: 'owner@gmail.com',
    google_drive_store_key: 'store_local_1',
    google_drive_store_folder_id: 'fld_store',
    status: 'active',
  };

  const svcA = createGoogleDriveBackupService({
    plugin: drive.plugin,
    isNativeAvailable: () => true,
    getState: () => state,
    getPrefs: () => prefs,
    savePrefs: (p) => { prefs = { ...prefs, ...p }; },
    getPendingOutboxEvents: async () => [],
    markOutboxSynced: async () => undefined,
    getCurrentDeviceSeq: async () => 1,
    saveLocalSafetySnapshot: async () => 'safety.json',
    applyAtomicRestore: async (next) => { state = next; },
    setWritesPaused: () => undefined,
    setSyncPaused: () => undefined,
    isOnline: () => true,
    loadCachedBaseState: (k) => cache.get(k) || null,
    saveCachedBaseState: (k, s) => { cache.set(k, s); },
    now: () => new Date('2026-12-26T10:00:00Z'),
  });

  // 1) Initial full upload (gzipped)
  const first = await svcA.uploadNow({ forceInitial: true });
  assert.equal(first.backupMode, 'full');
  assert.equal(first.compressed, true);
  assert.ok(first.compressionRatioPercent && first.compressionRatioPercent > 60, `Expected >60% compression ratio, got ${first.compressionRatioPercent}%`);

  // 2) Dedup skip when nothing changed
  const second = await svcA.uploadNow();
  assert.equal(second.backupMode, 'dedup_skipped');
  assert.equal(second.sizeBytes, 0);
  assert.equal(prefs.google_drive_dedup_skipped_count, 1);

  // 3) Small sale -> smart incremental delta uploaded!
  state = {
    ...state,
    sales: [...state.sales, { ...state.sales[0], id: 99, total_amount: 900, paid_amount: 900, remaining_amount: 0, sync_id: 'sale_99' }],
  };
  const third = await svcA.uploadNow();
  assert.equal(third.backupMode, 'incremental');
  assert.ok(third.sizeBytes < first.sizeBytes, 'Incremental gzip delta should be smaller than full gzip snapshot');

  // 4) Second phone tag is distinct so it never overwrites phone A
  assert.notEqual(sanitizeDeviceTag('phone_alpha_1111'), sanitizeDeviceTag('phone_beta_2222'));

  // 5) Quota exceeded -> clear Arabic error & storageQuotaWarning=true & local state untouched
  state = {
    ...state,
    sales: [...state.sales, { ...state.sales[0], id: 100, total_amount: 500, paid_amount: 500, remaining_amount: 0, sync_id: 'sale_100' }],
  };
  drive.setFailQuota(true);
  await assert.rejects(
    () => svcA.uploadNow(),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : '';
      return msg.includes('مساحة Google Drive ممتلئة');
    },
  );
  assert.equal(prefs.google_drive_storage_quota_warning, true);
  assert.equal(state.sales.length, 12, 'Local SQLite data must never be deleted on quota error');
});

test('MEASURED 30-day & 90-day Google Drive storage benchmark (pretty JSON vs minified vs gzip full vs gzip incremental+checkpoints)', async () => {
  const baseState = buildRealisticStoreState({ productsCount: 150, customersCount: 60, salesCount: 500 });
  const baseBuilt = await buildDriveDailyEnvelope({
    state: baseState,
    storeId: 1,
    userId: 1,
    deviceId: 'bench_dev1',
    storeKey: 'store_bench',
    dateKey: '2026-12-01',
    dayEvents: [],
    lastDeviceSeq: 500,
    isInitialHistoricalSnapshot: true,
  });

  const prettyBytes = Buffer.byteLength(JSON.stringify(baseBuilt.envelope, null, 2), 'utf8');
  const minifiedBytes = Buffer.byteLength(baseBuilt.json, 'utf8');
  const fullGzip = await compressAndVerifyJsonBackup(baseBuilt.json, prettyBytes);

  // Add 1 realistic day of 25 new sales + 50 sale items
  const nextDayState = buildRealisticStoreState({ productsCount: 150, customersCount: 60, salesCount: 500, extraSales: 25 });
  const baseSha = await computeSha256Hex(canonicalizeForChecksum(baseState));
  const deltaBuilt = await buildIncrementalDeltaEnvelope({
    baseState,
    currentState: nextDayState,
    storeId: 1,
    userId: 1,
    deviceId: 'bench_dev1',
    storeKey: 'store_bench',
    dateKey: '2026-12-02',
    baseSnapshotId: 'base_1',
    baseSnapshotFileName: '2026-12-01_full-chdev1.json.gz',
    baseSnapshotSha256: baseSha,
    chainIndex: 1,
    lastDeviceSeq: 525,
    dayOperations: [],
  });
  const deltaGzip = await compressAndVerifyJsonBackup(deltaBuilt.json, prettyBytes);

  // 30-day & 90-day projections strictly calculated from measured sample sizes above:
  // Legacy Build #84: 1 full pretty JSON per day with NO retention pruning
  const legacy30d = prettyBytes * 30;
  const legacy90d = prettyBytes * 90;

  // New system: 1 full checkpoint every 7 days + 6 incremental deltas per week,
  // with retention policy (30 recent daily + 4 full checkpoints)
  const new30d = (4 * fullGzip.stats.compressedBytes) + (26 * deltaGzip.stats.compressedBytes);
  const new90dRetained = (4 * fullGzip.stats.compressedBytes) + (26 * deltaGzip.stats.compressedBytes);
  const new90dRawCumulative = (13 * fullGzip.stats.compressedBytes) + (77 * deltaGzip.stats.compressedBytes);

  console.log('\n=== MEASURED STORAGE BENCHMARK (150 products, 60 customers, 500 sales + 25 sales/day) ===');
  console.log(`Pretty JSON (Build #84 single full): ${prettyBytes} B`);
  console.log(`Minified JSON (single full):         ${minifiedBytes} B (-${(((prettyBytes - minifiedBytes) / prettyBytes) * 100).toFixed(1)}%)`);
  console.log(`GZIP Full Snapshot (.json.gz):       ${fullGzip.stats.compressedBytes} B (-${fullGzip.stats.savedVsPrettyPercent}%)`);
  console.log(`GZIP Incremental Delta (25 sales):   ${deltaGzip.stats.compressedBytes} B (-${(((prettyBytes - deltaGzip.stats.compressedBytes) / prettyBytes) * 100).toFixed(1)}% vs Build #84 full)`);
  console.log(`30 days Legacy (no pruning):         ${legacy30d} B (${(legacy30d / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`30 days New (gzip + inc + ckpt):     ${new30d} B (${(new30d / 1024 / 1024).toFixed(2)} MB) -> Saved ${(((legacy30d - new30d) / legacy30d) * 100).toFixed(1)}%`);
  console.log(`90 days Legacy (no pruning):         ${legacy90d} B (${(legacy90d / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`90 days New (cumulative, no prune):  ${new90dRawCumulative} B (${(new90dRawCumulative / 1024 / 1024).toFixed(2)} MB) -> Saved ${(((legacy90d - new90dRawCumulative) / legacy90d) * 100).toFixed(1)}%`);
  console.log(`90 days New (with 30d/4full prune):  ${new90dRetained} B (${(new90dRetained / 1024 / 1024).toFixed(2)} MB) -> Saved ${(((legacy90d - new90dRetained) / legacy90d) * 100).toFixed(1)}%\n`);

  assert.ok(fullGzip.stats.compressedBytes < minifiedBytes);
  assert.ok(deltaGzip.stats.compressedBytes < fullGzip.stats.compressedBytes);
  assert.ok(new30d < legacy30d * 0.15, 'New system should cut 30-day Drive usage by >85%');
});
