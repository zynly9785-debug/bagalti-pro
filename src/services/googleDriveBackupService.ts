/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SyncOutboxEvent } from '../db/NativeSqliteStore.ts';
import type {
  DriveBackupFileSummary,
  DriveConflictRecord,
  SharedPreferences,
} from '../types/index.ts';
import {
  canonicalizeForChecksum,
  computeSha256Hex,
  createIntegrityBackupEnvelope,
  executeSafeRestore,
  verifyBackupIntegrity,
  type BackupIntegrityReport,
  type IntegrityBackupEnvelope,
} from './backupIntegrity.ts';
import {
  getLocalDateKey,
  mergeSanitizedRestoreState,
  sanitizeStateForLocalFile,
} from './dailyLocalSyncService.ts';
import {
  GOOGLE_DRIVE_BACKUPS_FOLDER,
  GOOGLE_DRIVE_ROOT_FOLDER,
  WEB_UNAVAILABLE_MESSAGE,
  getGoogleDrivePlugin,
  isNativeGoogleDriveAvailable,
  type GoogleDriveBackupPluginInterface,
  type NativeDriveFileInfo,
} from './googleDrivePlugin.ts';
import {
  applyConflictResolution,
  mergeDriveSnapshotsSafely,
  type DriveMergeResult,
} from './googleDriveMergeEngine.ts';

export const DRIVE_DAILY_FORMAT_VERSION = 2 as const;

export interface DriveDayOperationEntry {
  event_id: string;
  device_seq: number;
  device_id: string;
  entity: string;
  store_id: number;
  record_id: string;
  operation: string;
  payload_hash: string;
  created_at: string;
}

export interface DriveDailyBackupEnvelope extends IntegrityBackupEnvelope {
  formatVersion: typeof DRIVE_DAILY_FORMAT_VERSION;
  dateKey: string;
  isInitialHistoricalSnapshot: boolean;
  storeKey: string;
  updatedAt: string;
  lastDeviceSeq: number;
  operationsCount: number;
  dayOperations: DriveDayOperationEntry[];
  missedDaysCaughtUp?: string[];
  envelopeSha256: string;
}

export interface DriveSyncStateSnapshot {
  available: boolean;
  connected: boolean;
  email: string | null;
  storeKey: string | null;
  syncing: boolean;
  lastSyncAt: string | null;
  lastSyncDate: string | null;
  lastSyncedSeq: number;
  pendingCount: number;
  conflictCount: number;
  initialSnapshotDone: boolean;
  lastError: string | null;
  needsInteractiveAuth: boolean;
}

export interface DriveUploadResult {
  dateKey: string;
  fileId: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  lastDeviceSeq: number;
  operationsUploaded: number;
  syncedAt: string;
  isInitialHistoricalSnapshot: boolean;
}

export interface DriveRestoreCandidate {
  file: DriveBackupFileSummary;
  report: BackupIntegrityReport;
  lastDeviceSeq: number;
  operationsCount: number;
  updatedAt: string | null;
  isFallback: boolean;
  skippedCorruptFiles: string[];
}

export interface DriveBackupServiceDeps {
  plugin?: GoogleDriveBackupPluginInterface;
  isNativeAvailable?: () => boolean;
  getState: () => DatabaseState;
  getPrefs: () => SharedPreferences;
  savePrefs: (patch: Partial<SharedPreferences>) => void | Promise<void>;
  getPendingOutboxEvents: () => Promise<SyncOutboxEvent[]>;
  getAllOutboxEvents?: () => Promise<SyncOutboxEvent[]>;
  markOutboxSynced: (eventIds: string[]) => Promise<void>;
  getCurrentDeviceSeq: () => Promise<number>;
  saveLocalSafetySnapshot: (state: DatabaseState) => Promise<string>;
  applyAtomicRestore: (nextState: DatabaseState) => Promise<void>;
  setWritesPaused: (paused: boolean) => void;
  setSyncPaused: (paused: boolean) => void;
  flushPendingWrites?: () => Promise<void>;
  isOnline?: () => boolean;
  now?: () => Date;
}

export function buildStoreDriveKey(prefs: SharedPreferences): string {
  const cloudId = prefs.cloud_store_id?.trim();
  if (cloudId) {
    return `store_${cloudId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  const localId = prefs.store_id || 1;
  return `store_local_${localId}`;
}

export function ensureLocalDeviceId(prefs: SharedPreferences, savePrefs?: (p: Partial<SharedPreferences>) => void | Promise<void>): string {
  const existing = prefs.sync_device_id?.trim();
  if (existing) return existing;
  const generated =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? `dev_${globalThis.crypto.randomUUID()}`
      : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  void savePrefs?.({ sync_device_id: generated });
  return generated;
}

export function enumerateMissingDateKeys(lastDateKey: string | null | undefined, todayKey: string): string[] {
  if (!lastDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(lastDateKey) || lastDateKey >= todayKey) {
    return [];
  }
  const out: string[] = [];
  const start = new Date(`${lastDateKey}T12:00:00Z`);
  const end = new Date(`${todayKey}T12:00:00Z`);
  // Safety cap: keep up to 90 missed days in one catch-up sweep without runaway loops.
  const cursor = new Date(start.getTime() + 86_400_000);
  while (cursor.getTime() <= end.getTime() && out.length < 90) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

export function parseConflictsJson(raw?: string): DriveConflictRecord[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DriveConflictRecord[]) : [];
  } catch {
    return [];
  }
}

export function filterStoreOutboxEvents(events: SyncOutboxEvent[], storeId: number): SyncOutboxEvent[] {
  return [...events]
    .filter((evt) => evt.store_id === storeId)
    .sort((a, b) => a.device_seq - b.device_seq);
}

/** Builds a self-contained daily Drive backup envelope with SHA-256 verification and stripped secrets. */
export async function buildDriveDailyEnvelope(params: {
  state: DatabaseState;
  storeId: number;
  userId: number;
  deviceId: string;
  storeKey: string;
  dateKey: string;
  dayEvents: SyncOutboxEvent[];
  lastDeviceSeq: number;
  isInitialHistoricalSnapshot: boolean;
  missedDaysCaughtUp?: string[];
  now?: Date;
}): Promise<{ envelope: DriveDailyBackupEnvelope; json: string; sha256: string }> {
  const now = params.now || new Date();
  const { state: sanitizedRaw } = sanitizeStateForLocalFile(params.state);
  const baseEnvelope = await createIntegrityBackupEnvelope({
    state: sanitizedRaw as unknown as DatabaseState,
    store_id: params.storeId,
    user_id: params.userId,
    device_id: params.deviceId,
    createdAt: now.toISOString(),
  });

  const seenIds = new Set<string>();
  const dayOperations: DriveDayOperationEntry[] = [];
  for (const evt of [...params.dayEvents].sort((a, b) => a.device_seq - b.device_seq)) {
    if (seenIds.has(evt.event_id)) continue;
    seenIds.add(evt.event_id);
    dayOperations.push({
      event_id: evt.event_id,
      device_seq: evt.device_seq,
      device_id: params.deviceId,
      entity: evt.entity,
      store_id: evt.store_id,
      record_id: evt.record_id,
      operation: evt.operation,
      payload_hash: evt.payload_hash,
      created_at: evt.created_at,
    });
  }

  const withoutOuterHash: Omit<DriveDailyBackupEnvelope, 'envelopeSha256'> = {
    ...baseEnvelope,
    formatVersion: DRIVE_DAILY_FORMAT_VERSION,
    dateKey: params.dateKey,
    isInitialHistoricalSnapshot: params.isInitialHistoricalSnapshot,
    storeKey: params.storeKey,
    updatedAt: now.toISOString(),
    lastDeviceSeq: params.lastDeviceSeq,
    operationsCount: dayOperations.length,
    dayOperations,
    missedDaysCaughtUp: params.missedDaysCaughtUp?.length ? params.missedDaysCaughtUp : undefined,
  };

  // Use the canonical inner SHA-256 already verified by backupIntegrity.ts as the primary integrity digest,
  // plus compute outer envelopeSha256 covering dayOperations + metadata.
  const envelopeSha256 = await computeSha256Hex(canonicalizeForChecksum(withoutOuterHash));
  const envelope: DriveDailyBackupEnvelope = {
    ...withoutOuterHash,
    envelopeSha256,
  };
  const json = JSON.stringify(envelope, null, 2);
  return { envelope, json, sha256: envelope.sha256 };
}

/** Verifies both inner backupIntegrity SHA-256/relations AND outer Drive envelopeSha256 when present. */
export async function verifyDriveEnvelopeIntegrity(
  raw: unknown,
  expectedStoreId: number,
): Promise<BackupIntegrityReport & { lastDeviceSeq: number; operationsCount: number; updatedAt: string | null }> {
  const report = await verifyBackupIntegrity(raw, {
    expectedStoreId,
    requireMetadata: true,
    requireSha256: true,
    allowLegacyWithoutSchemaVersion: false,
  });
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const lastDeviceSeq = Number.isFinite(Number(obj.lastDeviceSeq)) ? Number(obj.lastDeviceSeq) : 0;
  const operationsCount = Number.isFinite(Number(obj.operationsCount)) ? Number(obj.operationsCount) : 0;
  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : report.metadata.createdAt;

  if (report.valid && typeof obj.envelopeSha256 === 'string' && obj.envelopeSha256.trim()) {
    const { envelopeSha256: provided, ...rest } = obj;
    const computedOuter = await computeSha256Hex(canonicalizeForChecksum(rest));
    if (computedOuter.toLowerCase() !== provided.trim().toLowerCase()) {
      return {
        ...report,
        valid: false,
        sha256Verified: false,
        error: 'تعارض بصمة التحقق الخارجية (envelopeSha256)؛ ملف النسخة الاحتياطية معدّل أو تالف.',
        errors: [...report.errors, 'فشل التحقق من بصمة envelopeSha256.'],
        lastDeviceSeq,
        operationsCount,
        updatedAt,
      };
    }
  }

  return { ...report, lastDeviceSeq, operationsCount, updatedAt };
}

function mapDriveFileInfo(file: NativeDriveFileInfo): DriveBackupFileSummary {
  const dateKey = file.name.replace(/\.json$/i, '');
  const props = file.appProperties || {};
  return {
    fileId: file.fileId,
    name: file.name,
    dateKey,
    sizeBytes: Number(file.sizeBytes || 0),
    modifiedTime: file.modifiedTime || '',
    sha256: props.sha256,
    lastDeviceSeq: props.lastDeviceSeq ? Number(props.lastDeviceSeq) : undefined,
    operationsCount: props.operationsCount ? Number(props.operationsCount) : undefined,
  };
}

export function createGoogleDriveBackupService(deps: DriveBackupServiceDeps) {
  const plugin = deps.plugin || getGoogleDrivePlugin();
  const isAvailable = () => (deps.isNativeAvailable ? deps.isNativeAvailable() : isNativeGoogleDriveAvailable());
  const nowFn = () => (deps.now ? deps.now() : new Date());
  const isOnline = () =>
    deps.isOnline
      ? deps.isOnline()
      : typeof navigator === 'undefined'
        ? true
        : navigator.onLine;

  let syncing = false;
  let activeUpload: Promise<DriveUploadResult> | null = null;
  const listeners = new Set<(status: DriveSyncStateSnapshot) => void>();

  const buildStatus = async (overrides?: Partial<DriveSyncStateSnapshot>): Promise<DriveSyncStateSnapshot> => {
    const prefs = deps.getPrefs();
    const pending = await deps.getPendingOutboxEvents().catch(() => []);
    const storeId = prefs.store_id || 1;
    const pendingCount = filterStoreOutboxEvents(pending, storeId).length;
    const conflicts = parseConflictsJson(prefs.google_drive_conflicts_json).filter((c) => c.status === 'pending');

    return {
      available: isAvailable(),
      connected: Boolean(prefs.google_drive_connected && prefs.google_drive_email),
      email: prefs.google_drive_email || null,
      storeKey: prefs.google_drive_store_key || buildStoreDriveKey(prefs),
      syncing,
      lastSyncAt: prefs.google_drive_last_sync_at || null,
      lastSyncDate: prefs.google_drive_last_sync_date || null,
      lastSyncedSeq: Number(prefs.google_drive_last_sync_seq || 0),
      pendingCount,
      conflictCount: conflicts.length,
      initialSnapshotDone: Boolean(prefs.google_drive_initial_snapshot_done),
      lastError: prefs.google_drive_last_error || null,
      needsInteractiveAuth: false,
      ...overrides,
    };
  };

  const emitStatus = async (overrides?: Partial<DriveSyncStateSnapshot>) => {
    const status = await buildStatus(overrides);
    for (const listener of listeners) {
      try {
        listener(status);
      } catch {
        // Ignore subscriber UI errors.
      }
    }
    return status;
  };

  const subscribeStatus = (listener: (status: DriveSyncStateSnapshot) => void) => {
    listeners.add(listener);
    void buildStatus().then(listener).catch(() => undefined);
    return () => {
      listeners.delete(listener);
    };
  };

  const ensureConnectedFolders = async () => {
    const prefs = deps.getPrefs();
    const storeKey = prefs.google_drive_store_key || buildStoreDriveKey(prefs);
    if (
      prefs.google_drive_root_folder_id &&
      prefs.google_drive_backups_folder_id &&
      prefs.google_drive_store_folder_id
    ) {
      return {
        rootFolderId: prefs.google_drive_root_folder_id,
        backupsFolderId: prefs.google_drive_backups_folder_id,
        storeFolderId: prefs.google_drive_store_folder_id,
        storeKey,
      };
    }
    const folders = await plugin.ensureFolders({
      rootName: GOOGLE_DRIVE_ROOT_FOLDER,
      backupsName: GOOGLE_DRIVE_BACKUPS_FOLDER,
      storeKey,
    });
    await deps.savePrefs({
      google_drive_store_key: storeKey,
      google_drive_root_folder_id: folders.rootFolderId,
      google_drive_backups_folder_id: folders.backupsFolderId,
      google_drive_store_folder_id: folders.storeFolderId,
    });
    return { ...folders, storeKey };
  };

  const performUpload = async (options?: {
    forceInitial?: boolean;
    dateKeyOverride?: string;
    scheduleOnlyIfOffline?: boolean;
  }): Promise<DriveUploadResult> => {
    if (!isAvailable()) {
      throw new Error(WEB_UNAVAILABLE_MESSAGE);
    }
    const prefs = deps.getPrefs();
    if (!prefs.google_drive_connected || !prefs.google_drive_email) {
      throw new Error('حساب Google Drive غير مرتبط حالياً.');
    }

    await deps.flushPendingWrites?.();

    const now = nowFn();
    const todayKey = options?.dateKeyOverride || getLocalDateKey(now);
    const storeId = prefs.store_id || 1;
    const userId = prefs.user_id || storeId;
    const deviceId = ensureLocalDeviceId(prefs, deps.savePrefs);
    const storeKey = prefs.google_drive_store_key || buildStoreDriveKey(prefs);
    const lastSyncedSeq = Number(prefs.google_drive_last_sync_seq || 0);
    const isInitial = Boolean(options?.forceInitial || !prefs.google_drive_initial_snapshot_done);

    const pendingAll = await deps.getPendingOutboxEvents();
    const storePending = filterStoreOutboxEvents(pendingAll, storeId);
    const currentSeq = Math.max(
      await deps.getCurrentDeviceSeq().catch(() => 0),
      storePending.length ? storePending[storePending.length - 1].device_seq : 0,
      lastSyncedSeq,
    );

    const missedDays = enumerateMissingDateKeys(prefs.google_drive_last_sync_date, todayKey);
    // Keep only events not yet confirmed as synced (and never drop them before verified upload!).
    const eventsToInclude = isInitial && deps.getAllOutboxEvents
      ? filterStoreOutboxEvents(await deps.getAllOutboxEvents(), storeId)
      : storePending.filter((evt) => evt.device_seq > lastSyncedSeq || evt.status !== 'sent');

    const { json, sha256, envelope } = await buildDriveDailyEnvelope({
      state: deps.getState(),
      storeId,
      userId,
      deviceId,
      storeKey,
      dateKey: todayKey,
      dayEvents: eventsToInclude,
      lastDeviceSeq: currentSeq,
      isInitialHistoricalSnapshot: isInitial,
      missedDaysCaughtUp: missedDays,
      now,
    });

    const fileName = `${todayKey}.json`;
    const appProperties: Record<string, string> = {
      app: 'baqalaty-pro',
      storeKey,
      dateKey: todayKey,
      sha256,
      lastDeviceSeq: String(currentSeq),
      operationsCount: String(envelope.operationsCount),
      formatVersion: String(DRIVE_DAILY_FORMAT_VERSION),
    };

    if (!isOnline()) {
      if (options?.scheduleOnlyIfOffline && prefs.google_drive_store_folder_id) {
        await plugin
          .stageAndScheduleBackgroundSync({
            storeFolderId: prefs.google_drive_store_folder_id,
            fileName,
            content: json,
            sha256,
            appProperties,
          })
          .catch(() => undefined);
      }
      throw new Error('لا يوجد اتصال بالإنترنت حالياً؛ تم الاحتفاظ بجميع العمليات محلياً وسيتم رفعها تلقائياً عند عودة الشبكة.');
    }

    const folders = await ensureConnectedFolders();

    // If a day boundary rolled over since last sync, seal previous day's file first before updating today's file.
    const prevDate = prefs.google_drive_last_sync_date;
    if (prevDate && prevDate < todayKey && !options?.dateKeyOverride) {
      const sealed = await buildDriveDailyEnvelope({
        state: deps.getState(),
        storeId,
        userId,
        deviceId,
        storeKey,
        dateKey: prevDate,
        dayEvents: eventsToInclude.filter((e) => e.created_at.slice(0, 10) <= prevDate),
        lastDeviceSeq: currentSeq,
        isInitialHistoricalSnapshot: false,
        now,
      });
      await plugin.uploadSnapshotAtomic({
        storeFolderId: folders.storeFolderId,
        fileName: `${prevDate}.json`,
        content: sealed.json,
        sha256: sealed.sha256,
        appProperties: {
          ...appProperties,
          dateKey: prevDate,
          sha256: sealed.sha256,
          operationsCount: String(sealed.envelope.operationsCount),
        },
      });
    }

    const uploaded = await plugin.uploadSnapshotAtomic({
      storeFolderId: folders.storeFolderId,
      fileName,
      content: json,
      sha256,
      appProperties,
    });

    if (!uploaded.verified || uploaded.verifiedSha256.toLowerCase() !== sha256.toLowerCase()) {
      throw new Error('تعذر التحقق من سلامة الملف المرفوع على Google Drive؛ لم تُحذف أي عملية معلقة.');
    }

    // ONLY mark outbox events as synced AFTER Drive confirms atomic upload + SHA-256 verification!
    const confirmedIds = storePending
      .filter((evt) => evt.device_seq <= currentSeq)
      .map((evt) => evt.event_id);
    if (confirmedIds.length > 0) {
      await deps.markOutboxSynced(confirmedIds);
    }

    const syncedAt = now.toISOString();
    await deps.savePrefs({
      google_drive_last_sync_at: syncedAt,
      google_drive_last_sync_date: todayKey,
      google_drive_last_sync_seq: currentSeq,
      google_drive_last_error: '',
      google_drive_initial_snapshot_done: true,
    });

    return {
      dateKey: todayKey,
      fileId: uploaded.fileId,
      fileName: uploaded.name || fileName,
      sizeBytes: uploaded.sizeBytes,
      sha256,
      lastDeviceSeq: currentSeq,
      operationsUploaded: confirmedIds.length,
      syncedAt,
      isInitialHistoricalSnapshot: isInitial,
    };
  };

  const uploadNow = async (options?: {
    forceInitial?: boolean;
    scheduleOnlyIfOffline?: boolean;
  }): Promise<DriveUploadResult> => {
    if (activeUpload) return activeUpload;
    syncing = true;
    await emitStatus();
    activeUpload = performUpload(options)
      .catch(async (err) => {
        const message = err instanceof Error ? err.message : 'تعذر رفع النسخة إلى Google Drive.';
        await deps.savePrefs({ google_drive_last_error: message });
        throw new Error(message);
      })
      .finally(async () => {
        syncing = false;
        activeUpload = null;
        await emitStatus();
      });
    return activeUpload;
  };

  const connect = async (switchAccount = false): Promise<{
    status: DriveSyncStateSnapshot;
    initialUpload?: DriveUploadResult;
    initialUploadError?: string;
  }> => {
    if (!isAvailable()) {
      throw new Error(WEB_UNAVAILABLE_MESSAGE);
    }
    const prefs = deps.getPrefs();
    const storeKey = buildStoreDriveKey(prefs);
    const nativeStatus = await plugin.connect({ storeKey, switchAccount });
    if (!nativeStatus.connected || !nativeStatus.email) {
      throw new Error('لم يكتمل ربط حساب Google Drive.');
    }

    const folders = await plugin.ensureFolders({
      rootName: GOOGLE_DRIVE_ROOT_FOLDER,
      backupsName: GOOGLE_DRIVE_BACKUPS_FOLDER,
      storeKey,
    });

    await deps.savePrefs({
      google_drive_connected: true,
      google_drive_email: nativeStatus.email,
      google_drive_store_key: storeKey,
      google_drive_root_folder_id: folders.rootFolderId,
      google_drive_backups_folder_id: folders.backupsFolderId,
      google_drive_store_folder_id: folders.storeFolderId,
      google_drive_auto_sync: true,
      google_drive_last_error: '',
      // If switching account, force a fresh full historical snapshot into the new Google account.
      ...(switchAccount ? { google_drive_initial_snapshot_done: false } : {}),
    });

    let initialUpload: DriveUploadResult | undefined;
    let initialUploadError: string | undefined;
    try {
      // Immediately create and upload full historical snapshot on first link!
      initialUpload = await uploadNow({ forceInitial: true, scheduleOnlyIfOffline: true });
    } catch (err) {
      initialUploadError = err instanceof Error ? err.message : 'تعذر رفع النسخة الأولى حالياً.';
    }

    const status = await emitStatus();
    return { status, initialUpload, initialUploadError };
  };

  const disconnect = async (): Promise<DriveSyncStateSnapshot> => {
    if (isAvailable()) {
      await plugin.disconnect().catch(() => undefined);
    }
    await deps.savePrefs({
      google_drive_connected: false,
      google_drive_email: '',
      google_drive_root_folder_id: '',
      google_drive_backups_folder_id: '',
      google_drive_store_folder_id: '',
      google_drive_last_error: '',
    });
    return emitStatus();
  };

  const listDailyFiles = async (): Promise<DriveBackupFileSummary[]> => {
    if (!isAvailable()) return [];
    const prefs = deps.getPrefs();
    if (!prefs.google_drive_connected) return [];
    const folders = await ensureConnectedFolders();
    const res = await plugin.listFiles({ storeFolderId: folders.storeFolderId });
    return (res.files || [])
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/i.test(f.name))
      .map(mapDriveFileInfo)
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  };

  /**
   * Finds the newest valid, uncorrupted backup belonging to this store.
   * Automatically skips corrupt latest files and falls back to the newest healthy prior snapshot.
   */
  const findLatestValidBackup = async (): Promise<DriveRestoreCandidate> => {
    const files = await listDailyFiles();
    if (files.length === 0) {
      throw new Error('لم يتم العثور على أي نسخة يومية لهذا المتجر داخل Google Drive.');
    }

    const prefs = deps.getPrefs();
    const expectedStoreId = prefs.store_id || 1;
    const skippedCorruptFiles: string[] = [];

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      try {
        const downloaded = await plugin.downloadFile({ fileId: file.fileId });
        const parsed = JSON.parse(downloaded.content);
        const report = await verifyDriveEnvelopeIntegrity(parsed, expectedStoreId);
        if (report.valid && report.state && report.counts) {
          return {
            file,
            report,
            lastDeviceSeq: report.lastDeviceSeq,
            operationsCount: report.operationsCount,
            updatedAt: report.updatedAt,
            isFallback: i > 0,
            skippedCorruptFiles,
          };
        }
        skippedCorruptFiles.push(`${file.name}: ${report.error || 'ملف تالف'}`);
      } catch (err) {
        skippedCorruptFiles.push(`${file.name}: ${err instanceof Error ? err.message : 'تعذرت القراءة'}`);
      }
    }

    throw new Error(
      `جميع النسخ الموجودة على Google Drive تالفة أو غير متوافقة (${skippedCorruptFiles.slice(0, 3).join(' | ')}). لم يتم تعديل بيانات المتجر.`,
    );
  };

  const restoreFromCandidate = async (candidate: DriveRestoreCandidate) => {
    const prefs = deps.getPrefs();
    const expectedStoreId = prefs.store_id || 1;
    const downloaded = await plugin.downloadFile({ fileId: candidate.file.fileId });
    const parsed = JSON.parse(downloaded.content);

    // Full integrity gate: pre-restore safety snapshot, write/sync pause, store isolation, SHA-256,
    // atomic replace, post-restore balance verification, and rollback on any failure.
    const gate = await executeSafeRestore({
      rawPayload: parsed,
      expectedStoreId,
      getCurrentState: () => deps.getState(),
      mergeState: (currentSnapshot, remoteState) => mergeSanitizedRestoreState(currentSnapshot, remoteState),
      saveSafetySnapshot: (snapshot) => deps.saveLocalSafetySnapshot(snapshot),
      applyAtomicRestore: (nextState) => deps.applyAtomicRestore(nextState),
      rollbackAtomicRestore: (prevState) => deps.applyAtomicRestore(prevState),
      setWritesPaused: (paused) => deps.setWritesPaused(paused),
      setSyncPaused: (paused) => deps.setSyncPaused(paused),
    });

    await deps.savePrefs({
      google_drive_last_sync_at: nowFn().toISOString(),
      google_drive_last_sync_date: candidate.file.dateKey,
      google_drive_last_error: '',
    });
    await emitStatus();
    return {
      restoredDate: candidate.file.dateKey,
      safetyFile: gate.safetyFile,
      counts: gate.counts,
      isFallback: candidate.isFallback,
      skippedCorruptFiles: candidate.skippedCorruptFiles,
    };
  };

  const mergeRemoteFileSafely = async (fileId: string): Promise<DriveMergeResult> => {
    const prefs = deps.getPrefs();
    const storeId = prefs.store_id || 1;
    const localDeviceId = ensureLocalDeviceId(prefs, deps.savePrefs);
    const downloaded = await plugin.downloadFile({ fileId });
    const parsed = JSON.parse(downloaded.content);
    const report = await verifyDriveEnvelopeIntegrity(parsed, storeId);
    if (!report.valid || !report.state) {
      throw new Error(report.error || 'ملف Google Drive تالف أو لا يخص هذا المتجر.');
    }

    const result = mergeDriveSnapshotsSafely(deps.getState(), report.state, {
      storeId,
      localDeviceId,
      remoteDeviceId: report.metadata.device_id || 'remote-device',
      existingConflicts: parseConflictsJson(prefs.google_drive_conflicts_json),
      nowIso: nowFn().toISOString(),
    });

    await deps.savePrefs({
      google_drive_conflicts_json: JSON.stringify(result.conflicts),
    });

    if (!result.verified) {
      throw new Error(
        `تم إيقاف الدمج التلقائي لحماية الأرصدة: ${result.verificationErrors.join(' ')}`,
      );
    }

    deps.setWritesPaused(true);
    deps.setSyncPaused(true);
    const prevSnapshot = JSON.parse(JSON.stringify(deps.getState())) as DatabaseState;
    try {
      await deps.saveLocalSafetySnapshot(prevSnapshot);
      await deps.applyAtomicRestore(result.mergedState);
    } catch (err) {
      await deps.applyAtomicRestore(prevSnapshot).catch(() => undefined);
      throw err;
    } finally {
      deps.setWritesPaused(false);
      deps.setSyncPaused(false);
    }

    await emitStatus();
    return result;
  };

  const listConflicts = (): DriveConflictRecord[] => {
    return parseConflictsJson(deps.getPrefs().google_drive_conflicts_json);
  };

  const resolveConflict = async (conflictId: string, choice: 'local' | 'remote') => {
    const conflicts = listConflicts();
    const target = conflicts.find((c) => c.conflict_id === conflictId);
    if (!target) throw new Error('لم يتم العثور على سجل التعارض.');
    const { nextState, resolvedConflict } = applyConflictResolution(
      deps.getState(),
      target,
      choice,
      nowFn().toISOString(),
    );
    await deps.applyAtomicRestore(nextState);
    const updated = conflicts.map((c) => (c.conflict_id === conflictId ? resolvedConflict : c));
    await deps.savePrefs({ google_drive_conflicts_json: JSON.stringify(updated) });
    await emitStatus();
    return resolvedConflict;
  };

  const refreshStatus = async (): Promise<DriveSyncStateSnapshot> => {
    if (!isAvailable()) return emitStatus({ available: false, connected: false });
    try {
      const native = await plugin.getStatus();
      if (native.lastBackgroundSyncAt) {
        await deps.savePrefs({ google_drive_last_sync_at: native.lastBackgroundSyncAt });
      }
      return emitStatus({
        available: native.available,
        connected: native.connected,
        email: native.email,
        storeKey: native.storeKey,
        needsInteractiveAuth: native.needsInteractiveAuth,
        lastError: native.lastBackgroundError || deps.getPrefs().google_drive_last_error || null,
      });
    } catch {
      return emitStatus();
    }
  };

  const triggerBackgroundSyncIfNeeded = async (): Promise<void> => {
    const prefs = deps.getPrefs();
    if (!isAvailable() || !prefs.google_drive_connected || prefs.google_drive_auto_sync === false) {
      return;
    }
    if (!isOnline()) return;
    const todayKey = getLocalDateKey(nowFn());
    const pending = filterStoreOutboxEvents(await deps.getPendingOutboxEvents().catch(() => []), prefs.store_id || 1);
    const needsRollover = Boolean(prefs.google_drive_last_sync_date && prefs.google_drive_last_sync_date < todayKey);
    const needsInitial = !prefs.google_drive_initial_snapshot_done;
    if (pending.length > 0 || needsRollover || needsInitial) {
      await uploadNow({ forceInitial: needsInitial, scheduleOnlyIfOffline: true }).catch(() => undefined);
    }
  };

  const inspectBackupFile = async (file: DriveBackupFileSummary): Promise<DriveRestoreCandidate> => {
    const prefs = deps.getPrefs();
    const expectedStoreId = prefs.store_id || 1;
    const downloaded = await plugin.downloadFile({ fileId: file.fileId });
    const parsed = JSON.parse(downloaded.content);
    const report = await verifyDriveEnvelopeIntegrity(parsed, expectedStoreId);
    if (!report.valid || !report.state || !report.counts) {
      throw new Error(report.error || `الملف ${file.name} تالف أو غير متوافق ولا يمكن استعادته.`);
    }
    return {
      file,
      report,
      lastDeviceSeq: report.lastDeviceSeq,
      operationsCount: report.operationsCount,
      updatedAt: report.updatedAt,
      isFallback: false,
      skippedCorruptFiles: [],
    };
  };

  return {
    subscribeStatus,
    buildStatus,
    refreshStatus,
    connect,
    disconnect,
    uploadNow,
    listDailyFiles,
    findLatestValidBackup,
    inspectBackupFile,
    restoreFromCandidate,
    mergeRemoteFileSafely,
    listConflicts,
    resolveConflict,
    triggerBackgroundSyncIfNeeded,
  };
}
