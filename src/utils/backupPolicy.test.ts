import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasUnsyncedLocalChanges,
  normalizeBackupRetainCount,
  selectLocalBackupFilesToPrune,
  shouldRunScheduledCloudBackup,
} from './backupPolicy.ts';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';

function emptyDbState(overrides: Partial<DatabaseState> = {}): DatabaseState {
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

test('normalizeBackupRetainCount preserves explicit 1000 and guards invalid values', () => {
  assert.equal(normalizeBackupRetainCount(1000), 1000);
  assert.equal(normalizeBackupRetainCount('1000'), 1000);
  assert.equal(normalizeBackupRetainCount(1), 1);
  assert.equal(normalizeBackupRetainCount(0), 7);
  assert.equal(normalizeBackupRetainCount(-3), 7);
  assert.equal(normalizeBackupRetainCount(''), 7);
  assert.equal(normalizeBackupRetainCount(undefined), 7);
});

test('hasUnsyncedLocalChanges detects pending local edits and tombstones accurately', () => {
  const prefs: SharedPreferences = {
    user_id: 1,
    store_id: 1,
    status: 'active',
    cloud_store_id: 'cloud-1',
    last_cloud_sync_at: '2026-12-18T10:00:00.000Z',
  };
  const syncedState = emptyDbState({
    products: [
      {
        id: 1,
        store_id: 1,
        name: 'حليب',
        barcode: '123',
        unit_type: 'قطعة',
        category: 'ألبان',
        cost_price: 100,
        sale_price: 150,
        quantity: 5,
        min_stock: 1,
        is_active: 1,
        created_at: '2026-12-18T09:00:00.000Z',
        _sync_updated_at: '2026-12-18T09:30:00.000Z',
      } as any,
    ],
  });
  assert.equal(hasUnsyncedLocalChanges(syncedState, prefs), false);

  const unsyncedEdit = emptyDbState({
    products: [
      {
        ...syncedState.products[0],
        _sync_updated_at: '2026-12-18T10:05:00.000Z',
      } as any,
    ],
  });
  assert.equal(hasUnsyncedLocalChanges(unsyncedEdit, prefs), true);

  const unsyncedTombstone = emptyDbState({
    sync_tombstones: [
      { store_id: 1, entity: 'expense', sync_id: 'exp-1', deleted_at: '2026-12-18T10:02:00.000Z' },
    ],
  });
  assert.equal(hasUnsyncedLocalChanges(unsyncedTombstone, prefs), true);
});

test('selectLocalBackupFilesToPrune keeps daily sync files, newly created backup, and skips when unsynced', () => {
  const files = [
    '2026-12-17.json',
    '2026-12-18.json',
    'sync-index.json',
    'نسخة_2026-12-15_10-00-00.zip',
    'نسخة_2026-12-16_10-00-00.zip',
    'نسخة_2026-12-17_10-00-00.zip',
    'نسخة_2026-12-18_10-00-00.zip',
  ];

  // Unsynced data prevents any pruning
  assert.deepEqual(
    selectLocalBackupFilesToPrune(files, 'نسخة_2026-12-18_10-00-00.zip', 2, true),
    [],
  );

  // Retain 1000 keeps all 4 backups untouched
  assert.deepEqual(
    selectLocalBackupFilesToPrune(files, 'نسخة_2026-12-18_10-00-00.zip', 1000, false),
    [],
  );

  // Retain 2 prunes only the 2 oldest ZIP backups and never touches daily JSON files or newest ZIP
  assert.deepEqual(
    selectLocalBackupFilesToPrune(files, 'نسخة_2026-12-18_10-00-00.zip', 2, false),
    ['نسخة_2026-12-16_10-00-00.zip', 'نسخة_2026-12-15_10-00-00.zip'],
  );
});

test('shouldRunScheduledCloudBackup respects frequency independently from local retain count', () => {
  const base: SharedPreferences = { user_id: 1, store_id: 1, status: 'active', cloud_store_id: 'cloud-1', backup_retain_count: 1000 };
  assert.equal(shouldRunScheduledCloudBackup({ ...base, cloud_backup_frequency: 'manual' }, 'startup'), false);
  assert.equal(shouldRunScheduledCloudBackup({ ...base, cloud_backup_frequency: 'shift_close' }, 'startup'), false);
  assert.equal(shouldRunScheduledCloudBackup({ ...base, cloud_backup_frequency: 'shift_close' }, 'shift_close'), true);
  assert.equal(
    shouldRunScheduledCloudBackup(
      { ...base, cloud_backup_frequency: 'daily', last_cloud_backup_at: '2026-12-18T01:00:00.000Z' },
      'startup',
      new Date('2026-12-18T12:00:00.000Z'),
    ),
    false,
  );
  assert.equal(
    shouldRunScheduledCloudBackup(
      { ...base, cloud_backup_frequency: 'daily', last_cloud_backup_at: '2026-12-17T01:00:00.000Z' },
      'startup',
      new Date('2026-12-18T12:00:00.000Z'),
    ),
    true,
  );
});
