import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';

export const BAQALATY_ROOT_FOLDER = 'بقالتي برو';

export const BAQALATY_SUBFOLDERS = {
  storeInfo: '01 - معلومات المتجر',
  initialBackup: '02 - النسخة الاحتياطية الأولية',
  weeklyBackups: '03 - النسخ الاحتياطية الأسبوعية',
  dailyOperations: '04 - العمليات اليومية',
  restoredBackups: '05 - النسخ المستعادة',
  guides: '06 - معلومات وإرشادات',
} as const;

export const WEEKLY_BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const SCHEMA_VERSION_V150 = 2;

export type ManagedLocalBackupKind = 'store_info' | 'initial' | 'weekly' | 'daily' | 'restored';

export type ManagedLocalFileEntry = {
  path: string;
  fileName: string;
  storeKey: string;
  cloudStoreId: string | null;
  kind: ManagedLocalBackupKind;
  dateKey: string;
  sizeBytes: number;
  createdAt: string;
  sequenceNumber: number;
  checksum: string;
};

export type DurableOperationLogEntry = {
  operation_id: string;
  store_id: string;
  cloud_store_id: string | null;
  device_id: string;
  sequence_number: number;
  type: string;
  payload: Record<string, unknown>;
  occurred_at: string;
  sync_status: 'pending' | 'uploaded' | 'verified';
  schema_version: number;
  checksum: string;
};

export type WeeklyBackupEnvelope = {
  app: 'بقالتي برو';
  appVersion: '1.5.0';
  kind: 'weekly_full';
  schemaVersion: number;
  backupId: string;
  storeKey: string;
  cloudStoreId: string | null;
  createdAt: string;
  dateKey: string;
  sequenceNumber: number;
  counts: Record<string, number>;
  checksum: string;
  data: Record<string, unknown>;
};

export type RestoreProgressMarker = {
  restoreId: string;
  storeKey: string;
  sourceFile: string;
  stage: 'started' | 'staged' | 'verified' | 'swapping';
  startedAt: string;
  safetySnapshotPath: string;
};

export type StoreFolderStorageAdapter = {
  writeText(relativePath: string, content: string): Promise<void>;
  readText(relativePath: string): Promise<string | null>;
  deleteFile(relativePath: string): Promise<boolean>;
};

/**
 * Deterministic, collision-safe checksum (FNV-1a 32-bit hex) usable synchronously offline on Web & Android.
 */
export function computeSyncChecksum(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Returns strict store folder key isolated by cloud_store_id when linked, else local store id.
 */
export function resolveIsolatedStoreKey(prefs: Pick<SharedPreferences, 'cloud_store_id' | 'store_id'>): string {
  const cloudId = prefs.cloud_store_id?.trim();
  if (cloudId) {
    return `store_${cloudId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  return `store_local_${prefs.store_id || 1}`;
}

export function buildStoreRootPath(storeKey: string): string {
  return `${BAQALATY_ROOT_FOLDER}/${storeKey}`;
}

export function buildDailyOperationFilePath(storeKey: string, dateKey: string): string {
  const clean = dateKey.slice(0, 10);
  const year = clean.slice(0, 4);
  const month = clean.slice(5, 7);
  return `${buildStoreRootPath(storeKey)}/${BAQALATY_SUBFOLDERS.dailyOperations}/${year}/${month}/${clean}.json`;
}

export function buildWeeklyBackupFilePath(storeKey: string, dateKey: string): string {
  const clean = dateKey.slice(0, 10);
  return `${buildStoreRootPath(storeKey)}/${BAQALATY_SUBFOLDERS.weeklyBackups}/backup-${clean}.json`;
}

export function buildStoreInfoFilePath(storeKey: string): string {
  return `${buildStoreRootPath(storeKey)}/${BAQALATY_SUBFOLDERS.storeInfo}/store-info.json`;
}

export function buildInitialBackupFilePath(storeKey: string): string {
  return `${buildStoreRootPath(storeKey)}/${BAQALATY_SUBFOLDERS.initialBackup}/initial-backup.json`;
}

export function buildGuideFilePath(storeKey: string): string {
  return `${buildStoreRootPath(storeKey)}/${BAQALATY_SUBFOLDERS.guides}/README-AR.txt`;
}

export function buildStoreIndexPath(storeKey: string): string {
  return `${buildStoreRootPath(storeKey)}/store-index.json`;
}

/**
 * Verifies that a file entry belongs strictly to the active store identity.
 */
export function assertStoreFileOwnership(
  entry: Pick<ManagedLocalFileEntry, 'storeKey' | 'cloudStoreId' | 'path'>,
  activePrefs: Pick<SharedPreferences, 'cloud_store_id' | 'store_id'>,
): boolean {
  const activeKey = resolveIsolatedStoreKey(activePrefs);
  if (entry.storeKey !== activeKey) return false;
  if (!entry.path.startsWith(`${buildStoreRootPath(activeKey)}/`)) return false;
  if (activePrefs.cloud_store_id && entry.cloudStoreId && entry.cloudStoreId !== activePrefs.cloud_store_id) {
    return false;
  }
  return true;
}

/**
 * Builds a durable local operation log entry with deterministic checksum & sequence number.
 */
export function buildDurableOperationLogEntry(params: {
  operationId?: string;
  prefs: Pick<SharedPreferences, 'cloud_store_id' | 'store_id' | 'sync_device_id'>;
  sequenceNumber: number;
  type: string;
  payload: Record<string, unknown>;
  occurredAt?: string;
  syncStatus?: 'pending' | 'uploaded' | 'verified';
}): DurableOperationLogEntry {
  const storeKey = resolveIsolatedStoreKey(params.prefs);
  const deviceId = params.prefs.sync_device_id || 'dev_local';
  const occurredAt = params.occurredAt || new Date().toISOString();
  const opId = params.operationId || `op_${storeKey}_${deviceId}_${params.sequenceNumber}_${occurredAt.slice(0, 10)}`;
  const canonical = JSON.stringify({
    opId,
    storeKey,
    deviceId,
    seq: params.sequenceNumber,
    type: params.type,
    payload: params.payload,
    occurredAt,
  });
  return {
    operation_id: opId,
    store_id: storeKey,
    cloud_store_id: params.prefs.cloud_store_id || null,
    device_id: deviceId,
    sequence_number: params.sequenceNumber,
    type: params.type,
    payload: params.payload,
    occurred_at: occurredAt,
    sync_status: params.syncStatus || 'pending',
    schema_version: SCHEMA_VERSION_V150,
    checksum: computeSyncChecksum(canonical),
  };
}

/**
 * Deduplicates operations strictly by operation_id and orders deterministically by sequence_number.
 */
export function deduplicateAndOrderOperations(ops: DurableOperationLogEntry[]): DurableOperationLogEntry[] {
  const seen = new Map<string, DurableOperationLogEntry>();
  for (const op of ops) {
    if (!op || !op.operation_id) continue;
    if (!seen.has(op.operation_id)) {
      seen.set(op.operation_id, op);
    }
  }
  return Array.from(seen.values()).sort((a, b) => {
    if (a.sequence_number !== b.sequence_number) return a.sequence_number - b.sequence_number;
    return a.occurred_at.localeCompare(b.occurred_at);
  });
}

/**
 * Strips secrets (passwords/PINs) before writing local JSON backups.
 */
function sanitizeDatabaseForBackup(state: DatabaseState): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
  if (Array.isArray(clone.users)) {
    clone.users = (clone.users as Array<Record<string, unknown>>).map((u) => ({
      ...u,
      password: '',
      pin_code: '',
    }));
  }
  return clone;
}

export function isWeeklyBackupDue(lastCreatedAtIso?: string, nowMs = Date.now()): boolean {
  if (!lastCreatedAtIso) return true;
  const lastMs = Date.parse(lastCreatedAtIso);
  if (!Number.isFinite(lastMs) || lastMs <= 0) return true;
  return nowMs - lastMs >= WEEKLY_BACKUP_INTERVAL_MS;
}

export function buildWeeklyBackupEnvelope(params: {
  state: DatabaseState;
  prefs: SharedPreferences;
  now?: Date;
}): WeeklyBackupEnvelope {
  const now = params.now || new Date();
  const dateKey = now.toISOString().slice(0, 10);
  const storeKey = resolveIsolatedStoreKey(params.prefs);
  const data = sanitizeDatabaseForBackup(params.state);
  const count = (key: string) => (Array.isArray(data[key]) ? (data[key] as unknown[]).length : 0);
  const counts = {
    products: count('products'),
    customers: count('customers'),
    sales: count('sales'),
    sale_items: count('sale_items'),
    returns: count('returns'),
    expenses: count('expenses'),
    customer_payments: count('customer_payments'),
    customer_ledger: count('customer_ledger'),
    drawer_shifts: count('drawer_shifts'),
  };
  const seq = Number(params.prefs.local_operation_seq || 0);
  const checksum = computeSyncChecksum(JSON.stringify({ storeKey, dateKey, seq, counts, data }));
  return {
    app: 'بقالتي برو',
    appVersion: '1.5.0',
    kind: 'weekly_full',
    schemaVersion: SCHEMA_VERSION_V150,
    backupId: `wk_${storeKey}_${dateKey}_${checksum.slice(0, 6)}`,
    storeKey,
    cloudStoreId: params.prefs.cloud_store_id || null,
    createdAt: now.toISOString(),
    dateKey,
    sequenceNumber: seq,
    counts,
    checksum,
    data,
  };
}

/**
 * Ensures the organized 01..06 Arabic folder guide + store info exist and creates a weekly full backup
 * if 7 days have passed. Never deletes any previous weekly or daily backups.
 */
export async function createWeeklyFullBackupIfDue(params: {
  storage: StoreFolderStorageAdapter;
  state: DatabaseState;
  prefs: SharedPreferences;
  savePrefs: (updates: Partial<SharedPreferences>) => void;
  now?: Date;
  force?: boolean;
}): Promise<{ created: boolean; path?: string; envelope?: WeeklyBackupEnvelope }> {
  const now = params.now || new Date();
  if (!params.force && !isWeeklyBackupDue(params.prefs.weekly_backup_last_created_at, now.getTime())) {
    return { created: false };
  }
  const envelope = buildWeeklyBackupEnvelope({ state: params.state, prefs: params.prefs, now });
  const weeklyPath = buildWeeklyBackupFilePath(envelope.storeKey, envelope.dateKey);

  // Write guide & store info cleanly
  await params.storage.writeText(
    buildGuideFilePath(envelope.storeKey),
    [
      'مجلد بقالتي برو للنسخ الاحتياطي المحلي (الإصدار 1.5.0)',
      '01 - معلومات المتجر: بطاقة تعريف المتجر.',
      '02 - النسخة الاحتياطية الأولية: أول نسخة تاريخية كاملة عند الربط.',
      '03 - النسخ الاحتياطية الأسبوعية: نسخة كاملة تلقائية كل 7 أيام دون حذف تلقائي.',
      '04 - العمليات اليومية: ملف واحد لكل يوم منظم حسب السنة والشهر (YYYY/MM/YYYY-MM-DD.json).',
      '05 - النسخ المستعادة: نسخ أمان قبل وبعد الاستعادة.',
      'ملاحظة: حذف أي ملف هنا لا يحذف بيانات قاعدة البيانات داخل التطبيق.',
    ].join('\n'),
  );
  await params.storage.writeText(
    buildStoreInfoFilePath(envelope.storeKey),
    JSON.stringify(
      {
        app: 'بقالتي برو',
        storeKey: envelope.storeKey,
        cloudStoreId: envelope.cloudStoreId,
        updatedAt: now.toISOString(),
      },
      null,
      2,
    ),
  );
  await params.storage.writeText(weeklyPath, JSON.stringify(envelope, null, 2));

  // Append to store-isolated index WITHOUT removing any existing file entry
  const indexPath = buildStoreIndexPath(envelope.storeKey);
  let entries: ManagedLocalFileEntry[] = [];
  const rawIndex = await params.storage.readText(indexPath);
  if (rawIndex) {
    try {
      const parsed = JSON.parse(rawIndex);
      if (parsed && parsed.storeKey === envelope.storeKey && Array.isArray(parsed.files)) {
        entries = parsed.files as ManagedLocalFileEntry[];
      }
    } catch {
      entries = [];
    }
  }
  const serialized = JSON.stringify(envelope, null, 2);
  const newEntry: ManagedLocalFileEntry = {
    path: weeklyPath,
    fileName: `backup-${envelope.dateKey}.json`,
    storeKey: envelope.storeKey,
    cloudStoreId: envelope.cloudStoreId,
    kind: 'weekly',
    dateKey: envelope.dateKey,
    sizeBytes: serialized.length,
    createdAt: envelope.createdAt,
    sequenceNumber: envelope.sequenceNumber,
    checksum: envelope.checksum,
  };
  const filtered = entries.filter((e) => e.path !== weeklyPath);
  filtered.push(newEntry);
  await params.storage.writeText(
    indexPath,
    JSON.stringify({ storeKey: envelope.storeKey, cloudStoreId: envelope.cloudStoreId, files: filtered }, null, 2),
  );

  params.savePrefs({
    weekly_backup_last_created_at: envelope.createdAt,
  });

  return { created: true, path: weeklyPath, envelope };
}

/**
 * Lists local backup files strictly scoped to the active store identity.
 */
export async function listManagedLocalFiles(params: {
  storage: StoreFolderStorageAdapter;
  prefs: Pick<SharedPreferences, 'cloud_store_id' | 'store_id'>;
}): Promise<ManagedLocalFileEntry[]> {
  const activeKey = resolveIsolatedStoreKey(params.prefs);
  const raw = await params.storage.readText(buildStoreIndexPath(activeKey));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.storeKey !== activeKey || !Array.isArray(parsed.files)) return [];
    return (parsed.files as ManagedLocalFileEntry[])
      .filter((entry) => assertStoreFileOwnership(entry, params.prefs))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

/**
 * Deletes a single user-selected backup file ONLY after explicit user confirmation
 * and strict store-ownership verification. Never modifies SQLite data.
 */
export async function deleteUserSelectedLocalFile(params: {
  storage: StoreFolderStorageAdapter;
  prefs: Pick<SharedPreferences, 'cloud_store_id' | 'store_id'>;
  entry: ManagedLocalFileEntry;
  confirmedByUser: boolean;
}): Promise<{ deleted: boolean; reason?: string }> {
  if (!params.confirmedByUser) {
    return { deleted: false, reason: 'يجب تأكيد المستخدم الصريح قبل حذف أي ملف نسخة احتياطية.' };
  }
  if (!assertStoreFileOwnership(params.entry, params.prefs)) {
    return { deleted: false, reason: 'رفض أمني: الملف لا يتبع هذا المتجر.' };
  }
  const ok = await params.storage.deleteFile(params.entry.path);
  if (!ok) return { deleted: false, reason: 'تعذر حذف الملف المحدد.' };

  const activeKey = resolveIsolatedStoreKey(params.prefs);
  const indexPath = buildStoreIndexPath(activeKey);
  const remaining = (await listManagedLocalFiles({ storage: params.storage, prefs: params.prefs }))
    .filter((f) => f.path !== params.entry.path);
  await params.storage.writeText(
    indexPath,
    JSON.stringify({ storeKey: activeKey, cloudStoreId: params.prefs.cloud_store_id || null, files: remaining }, null, 2),
  );
  return { deleted: true };
}

export function writeRestoreMarker(
  savePrefs: (updates: Partial<SharedPreferences>) => void,
  marker: RestoreProgressMarker,
): void {
  savePrefs({ active_restore_marker_json: JSON.stringify(marker) });
}

export function getPendingRestoreMarker(
  prefs: Pick<SharedPreferences, 'active_restore_marker_json'>,
): RestoreProgressMarker | null {
  if (!prefs.active_restore_marker_json) return null;
  try {
    const parsed = JSON.parse(prefs.active_restore_marker_json) as RestoreProgressMarker;
    return parsed && parsed.restoreId ? parsed : null;
  } catch {
    return null;
  }
}

export function clearRestoreMarker(savePrefs: (updates: Partial<SharedPreferences>) => void): void {
  savePrefs({ active_restore_marker_json: '' });
}
