/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';
import {
  ALL_BACKUP_COLLECTIONS,
  canonicalizeForChecksum,
  computeBackupBalances,
  computeBackupCounts,
  computeSha256Hex,
  type BackupBalancesSummary,
  type BackupCountsSummary,
} from '../services/backupIntegrity.ts';

export const INCREMENTAL_FORMAT_VERSION = 1 as const;

export interface IncrementalCollectionDelta {
  upserted: Array<Record<string, unknown>>;
  deletedKeys: string[];
}

export interface DriveIncrementalBackupEnvelope {
  app: 'بقالتي برو';
  backupKind: 'incremental';
  formatVersion: typeof INCREMENTAL_FORMAT_VERSION;
  schemaVersion: 2;
  store_id: number;
  user_id: number;
  device_id: string;
  storeKey: string;
  dateKey: string;
  createdAt: string;
  updatedAt: string;
  credentialsExcluded: true;
  baseSnapshotId?: string | null;
  baseSnapshotFileName: string;
  baseSnapshotSha256: string;
  previousBackupSha256?: string | null;
  chainIndex: number;
  lastDeviceSeq: number;
  operationsCount: number;
  dayOperations: Array<{
    event_id: string;
    device_seq: number;
    device_id: string;
    entity: string;
    store_id: number;
    record_id: string;
    operation: string;
    payload_hash: string;
    created_at: string;
  }>;
  changedCollections: Partial<Record<keyof DatabaseState, IncrementalCollectionDelta>>;
  changedRecordsCount: number;
  deletedRecordsCount: number;
  expectedStateSha256: string;
  expectedCounts: BackupCountsSummary;
  expectedBalances: BackupBalancesSummary;
  storePreferences?: Partial<SharedPreferences>;
  dataStartDate?: string;
  completenessStatus?: 'complete' | 'partial';
  completenessWarnings?: string[];
  envelopeSha256: string;
}

export function isIncrementalBackupEnvelope(raw: unknown): raw is DriveIncrementalBackupEnvelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj.backupKind === 'incremental' &&
    typeof obj.baseSnapshotFileName === 'string' &&
    obj.baseSnapshotFileName.trim().length > 0 &&
    typeof obj.baseSnapshotSha256 === 'string' &&
    obj.baseSnapshotSha256.trim().length > 0 &&
    typeof obj.expectedStateSha256 === 'string' &&
    Boolean(obj.changedCollections && typeof obj.changedCollections === 'object')
  );
}

export function getRecordStableKey(collection: keyof DatabaseState, row: Record<string, unknown>, fallbackIndex: number): string {
  if (collection === 'quick_products') {
    const storeId = String(row.store_id ?? '');
    const productId = String(row.product_id ?? '');
    if (storeId || productId) return `qp:${storeId}:${productId}`;
  }
  if (collection === 'sync_tombstones') {
    return `tomb:${String(row.store_id ?? '')}:${String(row.entity ?? '')}:${String(row.sync_id ?? '')}`;
  }
  if (row.sync_id !== undefined && row.sync_id !== null && String(row.sync_id).trim() !== '') {
    return `sid:${String(row.sync_id)}`;
  }
  if (row.event_id !== undefined && row.event_id !== null && String(row.event_id).trim() !== '') {
    return `evt:${String(row.event_id)}`;
  }
  if (row.id !== undefined && row.id !== null && String(row.id).trim() !== '') {
    return `id:${String(row.id)}`;
  }
  return `idx:${fallbackIndex}`;
}

/**
 * Builds a deterministic, checksum-verified incremental delta envelope against a verified base full state.
 * Preserves all original IDs, records explicit deletions, and embeds `expectedStateSha256`,
 * `expectedCounts`, and `expectedBalances` so restoration verifies 100% fidelity before applying.
 */
export async function buildIncrementalDeltaEnvelope(params: {
  baseState: DatabaseState;
  currentState: DatabaseState;
  storeId: number;
  userId: number;
  deviceId: string;
  storeKey: string;
  dateKey: string;
  baseSnapshotId?: string | null;
  baseSnapshotFileName: string;
  baseSnapshotSha256: string;
  previousBackupSha256?: string | null;
  chainIndex: number;
  lastDeviceSeq: number;
  dayOperations: DriveIncrementalBackupEnvelope['dayOperations'];
  storePreferences?: Partial<SharedPreferences>;
  dataStartDate?: string;
  completenessStatus?: 'complete' | 'partial';
  completenessWarnings?: string[];
  now?: Date;
}): Promise<{ envelope: DriveIncrementalBackupEnvelope; json: string; sha256: string }> {
  const now = params.now || new Date();
  const changedCollections: Partial<Record<keyof DatabaseState, IncrementalCollectionDelta>> = {};
  let changedRecordsCount = 0;
  let deletedRecordsCount = 0;

  for (const collection of ALL_BACKUP_COLLECTIONS) {
    const baseRows = (params.baseState[collection] || []) as unknown as Array<Record<string, unknown>>;
    const currRows = (params.currentState[collection] || []) as unknown as Array<Record<string, unknown>>;

    const baseMap = new Map<string, string>();
    baseRows.forEach((row, i) => {
      const k = getRecordStableKey(collection, row, i);
      baseMap.set(k, canonicalizeForChecksum(row));
    });

    const currKeys = new Set<string>();
    const upserted: Array<Record<string, unknown>> = [];

    currRows.forEach((row, i) => {
      const k = getRecordStableKey(collection, row, i);
      currKeys.add(k);
      const currCanon = canonicalizeForChecksum(row);
      const prevCanon = baseMap.get(k);
      if (prevCanon !== currCanon) {
        upserted.push(row);
      }
    });

    const deletedKeys: string[] = [];
    for (const k of baseMap.keys()) {
      if (!currKeys.has(k)) {
        deletedKeys.push(k);
      }
    }

    if (upserted.length > 0 || deletedKeys.length > 0) {
      changedCollections[collection] = { upserted, deletedKeys };
      changedRecordsCount += upserted.length;
      deletedRecordsCount += deletedKeys.length;
    }
  }

  const expectedStateSha256 = await computeSha256Hex(canonicalizeForChecksum(params.currentState));
  const expectedCounts = computeBackupCounts(params.currentState);
  const expectedBalances = computeBackupBalances(params.currentState);

  const withoutOuterHash: Omit<DriveIncrementalBackupEnvelope, 'envelopeSha256'> = {
    app: 'بقالتي برو',
    backupKind: 'incremental',
    formatVersion: INCREMENTAL_FORMAT_VERSION,
    schemaVersion: 2,
    store_id: params.storeId,
    user_id: params.userId,
    device_id: params.deviceId,
    storeKey: params.storeKey,
    dateKey: params.dateKey,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    credentialsExcluded: true,
    baseSnapshotId: params.baseSnapshotId || null,
    baseSnapshotFileName: params.baseSnapshotFileName,
    baseSnapshotSha256: params.baseSnapshotSha256,
    previousBackupSha256: params.previousBackupSha256 || null,
    chainIndex: params.chainIndex,
    lastDeviceSeq: params.lastDeviceSeq,
    operationsCount: params.dayOperations.length,
    dayOperations: params.dayOperations,
    changedCollections,
    changedRecordsCount,
    deletedRecordsCount,
    expectedStateSha256,
    expectedCounts,
    expectedBalances,
    storePreferences:
      params.storePreferences && Object.keys(params.storePreferences).length > 0
        ? params.storePreferences
        : undefined,
    dataStartDate: params.dataStartDate,
    completenessStatus: params.completenessStatus || 'complete',
    completenessWarnings: params.completenessWarnings?.length ? params.completenessWarnings : undefined,
  };

  const envelopeSha256 = await computeSha256Hex(canonicalizeForChecksum(withoutOuterHash));
  const envelope: DriveIncrementalBackupEnvelope = {
    ...withoutOuterHash,
    envelopeSha256,
  };
  const json = JSON.stringify(envelope);
  return { envelope, json, sha256: expectedStateSha256 };
}

/**
 * Reconstructs the exact DatabaseState by applying an incremental delta on top of a verified base state.
 * Fails loudly if outer hash, base hash, or reconstructed state SHA-256 does not match.
 */
export async function reconstructStateFromIncremental(params: {
  baseState: DatabaseState;
  baseSha256: string;
  delta: DriveIncrementalBackupEnvelope;
}): Promise<{
  ok: true;
  state: DatabaseState;
  stateSha256: string;
  counts: BackupCountsSummary;
  balances: BackupBalancesSummary;
} | {
  ok: false;
  reasonCode: 'outer_hash_mismatch' | 'base_hash_mismatch' | 'reconstructed_hash_mismatch';
  errorAr: string;
}> {
  const { envelopeSha256, ...rest } = params.delta;
  const computedOuter = await computeSha256Hex(canonicalizeForChecksum(rest));
  if (computedOuter.toLowerCase() !== (envelopeSha256 || '').trim().toLowerCase()) {
    return {
      ok: false,
      reasonCode: 'outer_hash_mismatch',
      errorAr: 'بصمة سلامة النسخة المتدرجة غير متطابقة؛ قد يكون الملف ناقصاً أو معدلاً.',
    };
  }

  if (params.baseSha256.trim().toLowerCase() !== params.delta.baseSnapshotSha256.trim().toLowerCase()) {
    return {
      ok: false,
      reasonCode: 'base_hash_mismatch',
      errorAr: `النسخة الأساسية "${params.delta.baseSnapshotFileName}" لا تطابق البصمة المطلوبة لإعادة البناء بأمان.`,
    };
  }

  const nextState = JSON.parse(JSON.stringify(params.baseState)) as DatabaseState;

  for (const collection of ALL_BACKUP_COLLECTIONS) {
    const patch = params.delta.changedCollections[collection];
    if (!patch) continue;

    const existingRows = ((nextState[collection] || []) as unknown as Array<Record<string, unknown>>);
    const deletedSet = new Set(patch.deletedKeys || []);
    const rowMap = new Map<string, Record<string, unknown>>();
    const orderedKeys: string[] = [];

    existingRows.forEach((row, i) => {
      const k = getRecordStableKey(collection, row, i);
      if (deletedSet.has(k)) return;
      if (!rowMap.has(k)) orderedKeys.push(k);
      rowMap.set(k, row);
    });

    (patch.upserted || []).forEach((row, i) => {
      const k = getRecordStableKey(collection, row, existingRows.length + i);
      if (!rowMap.has(k)) orderedKeys.push(k);
      rowMap.set(k, row);
    });

    const rebuilt = orderedKeys.map((k) => rowMap.get(k)!);
    (nextState as unknown as Record<string, unknown>)[collection] = rebuilt;
  }

  const computedStateSha = await computeSha256Hex(canonicalizeForChecksum(nextState));
  if (computedStateSha.toLowerCase() !== params.delta.expectedStateSha256.trim().toLowerCase()) {
    return {
      ok: false,
      reasonCode: 'reconstructed_hash_mismatch',
      errorAr: 'فشل التحقق من تطابق البيانات المعاد بناؤها مع بصمة النسخة المتدرجة. لم يتم استبدال أي بيانات محلية.',
    };
  }

  return {
    ok: true,
    state: nextState,
    stateSha256: computedStateSha,
    counts: computeBackupCounts(nextState),
    balances: computeBackupBalances(nextState),
  };
}
