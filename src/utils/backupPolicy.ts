import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';

export const DEFAULT_LOCAL_BACKUP_RETAIN_COUNT = 7;

const LOCAL_BACKUP_ZIP_PATTERN = /^نسخة_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.zip$/;

const CLOUD_SYNCED_COLLECTIONS: ReadonlyArray<keyof DatabaseState> = [
  'products',
  'customers',
  'sales',
  'sale_items',
  'returns',
  'expenses',
  'customer_payments',
  'customer_ledger',
  'customer_payment_plans',
  'customer_communications',
  'customer_merge_records',
  'drawer_shifts',
  'quick_products',
];

/**
 * Normalizes the user-configured local backup retention count.
 * Preserves large explicit values such as 1000 without capping or resetting.
 */
export function normalizeBackupRetainCount(
  value: unknown,
  fallback = DEFAULT_LOCAL_BACKUP_RETAIN_COUNT,
): number {
  const num = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.floor(num);
}

/**
 * Returns true if the store is linked to cloud sync and still has local edits,
 * deletions, or preference changes newer than `last_cloud_sync_at`.
 * Used as a strict safety guard so older local backups are never pruned while
 * unsynced changes exist.
 */
export function hasUnsyncedLocalChanges(
  state: DatabaseState,
  prefs: SharedPreferences,
): boolean {
  if (!prefs.cloud_store_id) return false;
  const storeId = prefs.store_id;
  if (!storeId) return false;

  const tombstones = (state.sync_tombstones || []).some((row: { store_id: number }) => row.store_id === storeId);
  if (tombstones) return true;

  const lastSyncedAt = prefs.last_cloud_sync_at || '';
  if ((prefs.store_preferences_updated_at || '') > lastSyncedAt) {
    return true;
  }

  for (const collection of CLOUD_SYNCED_COLLECTIONS) {
    const rows = (state[collection] || []) as Array<Record<string, unknown>>;
    for (const row of rows) {
      if (Number(row.store_id) !== storeId) continue;
      if (!lastSyncedAt) return true;
      const updatedAt = typeof row._sync_updated_at === 'string' ? row._sync_updated_at : '';
      if (!updatedAt || updatedAt > lastSyncedAt) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Selects only obsolete manual local backup ZIP files (`نسخة_YYYY-MM-DD_HH-mm-ss.zip`)
 * for pruning AFTER a new backup is confirmed written.
 *
 * Safety invariants:
 * - Never touches daily sync JSON files (`YYYY-MM-DD.json`) or `sync-index.json`.
 * - Never deletes `newlyCreatedFileName`.
 * - Returns an empty list if `unsyncedPending` is true.
 * - Keeps the newest `retainCount` manual backup ZIPs restorable.
 */
export function selectLocalBackupFilesToPrune(
  fileNames: string[],
  newlyCreatedFileName: string,
  retainCountValue: unknown,
  unsyncedPending: boolean,
): string[] {
  if (unsyncedPending) return [];
  const retainCount = normalizeBackupRetainCount(retainCountValue);
  const uniqueBackups = Array.from(
    new Set(fileNames.filter((name) => LOCAL_BACKUP_ZIP_PATTERN.test(name))),
  );
  if (!uniqueBackups.includes(newlyCreatedFileName)) {
    uniqueBackups.push(newlyCreatedFileName);
  }
  uniqueBackups.sort((a, b) => b.localeCompare(a));
  if (uniqueBackups.length <= retainCount) return [];
  return uniqueBackups
    .slice(retainCount)
    .filter((name) => name !== newlyCreatedFileName);
}

export type CloudBackupTrigger = 'startup' | 'resume' | 'shift_close';

function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Evaluates the cloud backup schedule independently from local `backup_retain_count`.
 */
export function shouldRunScheduledCloudBackup(
  prefs: SharedPreferences,
  trigger: CloudBackupTrigger,
  now: Date = new Date(),
): boolean {
  if (!prefs.cloud_store_id) return false;
  const freq = prefs.cloud_backup_frequency || 'manual';
  if (freq === 'manual') return false;
  if (freq === 'shift_close') return trigger === 'shift_close';

  const lastRaw = prefs.last_cloud_backup_at;
  if (!lastRaw) return true;
  const lastTime = Date.parse(lastRaw);
  if (!Number.isFinite(lastTime)) return true;

  const elapsedMs = now.getTime() - lastTime;
  if (freq === 'daily') {
    return elapsedMs >= 24 * 60 * 60 * 1000 || localDayKey(new Date(lastTime)) !== localDayKey(now);
  }
  if (freq === 'weekly') {
    return elapsedMs >= 7 * 24 * 60 * 60 * 1000;
  }
  return false;
}
