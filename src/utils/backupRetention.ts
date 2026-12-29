/**
 * Policy (v1.5.0): Automatic deletion of daily or weekly backups is strictly disabled.
 * Users retain full control over deleting their own backup files after explicit confirmation.
 */
export const AUTO_DELETE_BACKUPS_DISABLED = true;

/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const DEFAULT_DRIVE_DAILY_RETAIN_COUNT = 30;
export const DEFAULT_DRIVE_FULL_CHECKPOINT_RETAIN_COUNT = 4;
export const DEFAULT_INCREMENTAL_CHAIN_MAX_LEN = 7;

export type DriveBackupKind = 'full' | 'incremental' | 'legacy';

export interface RetentionFileMeta {
  fileId: string;
  name: string;
  dateKey: string;
  sizeBytes: number;
  modifiedTime?: string;
  backupKind: DriveBackupKind;
  baseSnapshotFileName?: string | null;
  baseSnapshotId?: string | null;
  isHealthy?: boolean;
}

export interface RetentionPlan {
  keepFileIds: string[];
  pruneFiles: RetentionFileMeta[];
  protectedDependencyIds: string[];
  dailyRetainCount: number;
  fullCheckpointRetainCount: number;
}

const BACKUP_FILE_NAME_REGEX = /^(\d{4}-\d{2}-\d{2})(?:_([a-z0-9-]+))?\.json(\.gz)?$/i;

export function isSupportedDriveBackupFileName(fileName: string): boolean {
  return BACKUP_FILE_NAME_REGEX.test(fileName.trim());
}

export function extractDateKeyFromBackupName(fileName: string): string {
  const m = fileName.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

export function sanitizeDeviceTag(deviceId: string | null | undefined): string {
  const clean = (deviceId || 'dev')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (!clean) return 'dev1';
  return clean.slice(-6).padStart(4, '0');
}

export function buildDriveBackupFileName(params: {
  dateKey: string;
  backupKind: 'full' | 'incremental';
  deviceTag: string;
  compressed: boolean;
}): string {
  const ext = params.compressed ? '.json.gz' : '.json';
  const suffix = params.backupKind === 'full' ? `full-${params.deviceTag}` : `inc-${params.deviceTag}`;
  return `${params.dateKey}_${suffix}${ext}`;
}

export function inferBackupKindFromName(name: string): DriveBackupKind {
  const lower = name.toLowerCase();
  if (lower.includes('_inc-')) return 'incremental';
  if (lower.includes('_full-')) return 'full';
  return 'legacy';
}

export function normalizeDriveRetentionConfig(raw?: {
  dailyRetainCount?: number;
  fullCheckpointRetainCount?: number;
}): { dailyRetainCount: number; fullCheckpointRetainCount: number } {
  const daily = Number(raw?.dailyRetainCount);
  const full = Number(raw?.fullCheckpointRetainCount);
  return {
    dailyRetainCount: Number.isFinite(daily) && daily >= 7 ? Math.floor(daily) : DEFAULT_DRIVE_DAILY_RETAIN_COUNT,
    fullCheckpointRetainCount: Number.isFinite(full) && full >= 2 ? Math.floor(full) : DEFAULT_DRIVE_FULL_CHECKPOINT_RETAIN_COUNT,
  };
}

/**
 * Computes a provably safe Drive pruning plan.
 *
 * Strict safety invariants:
 * 1. NEVER deletes while upload or restore is active (caller checks `isBusy`).
 * 2. NEVER deletes `newlyUploadedFileId` or the newest healthy backup.
 * 3. Keeps at least `dailyRetainCount` most recent daily backup files.
 * 4. Keeps at least `fullCheckpointRetainCount` most recent full/legacy snapshots.
 * 5. Transitive closure: NEVER deletes ANY full/base snapshot referenced by ANY kept incremental backup.
 */
export function computeSafeDriveRetentionPlan(params: {
  files: RetentionFileMeta[];
  newlyUploadedFileId?: string | null;
  dailyRetainCount?: number;
  fullCheckpointRetainCount?: number;
  isBusy?: boolean;
}): RetentionPlan {
  const { dailyRetainCount, fullCheckpointRetainCount } = normalizeDriveRetentionConfig({
    dailyRetainCount: params.dailyRetainCount,
    fullCheckpointRetainCount: params.fullCheckpointRetainCount,
  });

  const sorted = [...params.files]
    .filter((f) => Boolean(f.fileId) && isSupportedDriveBackupFileName(f.name))
    .sort((a, b) => {
      const dateCmp = b.dateKey.localeCompare(a.dateKey);
      if (dateCmp !== 0) return dateCmp;
      return (b.modifiedTime || '').localeCompare(a.modifiedTime || '');
    });

  if (params.isBusy || sorted.length === 0) {
    return {
      keepFileIds: sorted.map((f) => f.fileId),
      pruneFiles: [],
      protectedDependencyIds: [],
      dailyRetainCount,
      fullCheckpointRetainCount,
    };
  }

  const keepSet = new Set<string>();
  const depSet = new Set<string>();

  // 1) Always protect newly uploaded file
  if (params.newlyUploadedFileId) {
    keepSet.add(params.newlyUploadedFileId);
  }

  // 2) Always protect the newest healthy backup (fallback to newest file if unknown)
  const newestHealthy = sorted.find((f) => f.isHealthy !== false);
  if (newestHealthy) {
    keepSet.add(newestHealthy.fileId);
  } else {
    keepSet.add(sorted[0].fileId);
  }

  // 3) Keep the most recent N daily backups
  for (const file of sorted.slice(0, dailyRetainCount)) {
    keepSet.add(file.fileId);
  }

  // 4) Keep the most recent M full/legacy checkpoint snapshots
  const fullSnapshots = sorted.filter((f) => f.backupKind === 'full' || f.backupKind === 'legacy');
  for (const snap of fullSnapshots.slice(0, fullCheckpointRetainCount)) {
    keepSet.add(snap.fileId);
  }

  // 5) Build lookup maps and protect transitive base snapshot dependencies for every kept incremental backup
  const byId = new Map<string, RetentionFileMeta>();
  const byName = new Map<string, RetentionFileMeta>();
  for (const f of sorted) {
    byId.set(f.fileId, f);
    byName.set(f.name.toLowerCase(), f);
  }

  const queue = Array.from(keepSet);
  const visited = new Set<string>(queue);
  while (queue.length > 0) {
    const id = queue.shift()!;
    const current = byId.get(id);
    if (!current || current.backupKind !== 'incremental') continue;

    const depById = current.baseSnapshotId ? byId.get(current.baseSnapshotId) : undefined;
    const depByName = current.baseSnapshotFileName ? byName.get(current.baseSnapshotFileName.toLowerCase()) : undefined;
    const dep = depById || depByName;
    if (dep) {
      keepSet.add(dep.fileId);
      depSet.add(dep.fileId);
      if (!visited.has(dep.fileId)) {
        visited.add(dep.fileId);
        queue.push(dep.fileId);
      }
    }
  }

  const pruneFiles = sorted.filter((f) => !keepSet.has(f.fileId));
  return {
    keepFileIds: sorted.filter((f) => keepSet.has(f.fileId)).map((f) => f.fileId),
    pruneFiles,
    protectedDependencyIds: Array.from(depSet),
    dailyRetainCount,
    fullCheckpointRetainCount,
  };
}
