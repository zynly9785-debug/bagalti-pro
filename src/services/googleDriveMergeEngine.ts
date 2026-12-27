/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { DriveConflictEntity, DriveConflictRecord } from '../types/index.ts';
import {
  computeBackupBalances,
  type BackupBalancesSummary,
} from './backupIntegrity.ts';

/**
 * Financial & audit collections are treated strictly as immutable append-only records.
 * We NEVER apply last-write-wins (LWW) silently to balances, sales, debts, payments, or cash shifts.
 */
export const APPEND_ONLY_FINANCIAL_COLLECTIONS: ReadonlyArray<keyof DatabaseState> = [
  'sales',
  'sale_items',
  'returns',
  'expenses',
  'customer_payments',
  'customer_ledger',
  'customer_credit_transactions',
  'drawer_shifts',
  'drawer_close_reports',
];

/**
 * Mutable master-data collections require field-level conflict detection across devices
 * rather than silently overwriting a newer or divergent edit from another device.
 */
export const CONFLICT_TRACKED_MUTABLE_COLLECTIONS: ReadonlyArray<DriveConflictEntity> = [
  'products',
  'customers',
  'customer_payment_plans',
  'quick_products',
];

const IGNORED_DIFF_KEYS = new Set([
  'updated_at',
  '_sync_updated_at',
  'created_at',
  'last_synced_at',
]);

export interface DriveMergeOptions {
  storeId: number;
  localDeviceId: string;
  remoteDeviceId: string;
  existingConflicts?: DriveConflictRecord[];
  nowIso?: string;
}

export interface DriveMergeResult {
  mergedState: DatabaseState;
  addedCounts: Record<string, number>;
  skippedDuplicates: Record<string, number>;
  conflicts: DriveConflictRecord[];
  newConflicts: DriveConflictRecord[];
  localBalances: BackupBalancesSummary;
  remoteBalances: BackupBalancesSummary;
  mergedBalances: BackupBalancesSummary;
  verified: boolean;
  verificationErrors: string[];
}

function asArray(state: Partial<DatabaseState>, key: keyof DatabaseState): Record<string, unknown>[] {
  const value = state[key];
  return Array.isArray(value) ? (value as unknown as Record<string, unknown>[]) : [];
}

function stableRecordIdentity(collection: keyof DatabaseState, record: Record<string, unknown>): string {
  const storeId = record.store_id ?? 'global';
  // Composite primary-key tables MUST always be keyed by their real PK before sync_id
  // so two devices with different sync_ids can never insert duplicate composite rows.
  if (collection === 'quick_products') {
    const pid = record.product_id ?? record.id ?? JSON.stringify(record);
    return `quick_products:${storeId}:${pid}`;
  }
  if (collection === 'sync_tombstones') {
    const ent = typeof record.entity === 'string' ? record.entity.trim() : '';
    const tSyncId = typeof record.sync_id === 'string' ? record.sync_id.trim() : '';
    return `sync_tombstones:${storeId}:${ent}:${tSyncId}`;
  }
  if (collection === 'customer_credit_transactions') {
    const idemp = typeof record.idempotency_key === 'string' && record.idempotency_key.trim() ? record.idempotency_key.trim() : null;
    if (idemp) return `customer_credit_transactions:${storeId}:idemp:${idemp}`;
  }

  // Prefer globally unique sync_id / event_id when present so multi-device imports never collide on local autoincrement IDs.
  const syncId = typeof record.sync_id === 'string' && record.sync_id.trim() ? record.sync_id.trim() : null;
  if (syncId) return `${String(collection)}:sync:${syncId}`;

  const eventId = typeof record.event_id === 'string' && record.event_id.trim() ? record.event_id.trim() : null;
  if (eventId) return `${String(collection)}:evt:${eventId}`;

  const id = record.id ?? record.product_id ?? record.phone ?? JSON.stringify(record);
  return `${String(collection)}:${storeId}:${id}`;
}

function stableContentSignature(record: Record<string, unknown>): string {
  const keys = Object.keys(record)
    .filter((k) => !IGNORED_DIFF_KEYS.has(k))
    .sort();
  const normalized: Record<string, unknown> = {};
  for (const k of keys) normalized[k] = record[k];
  return JSON.stringify(normalized);
}

function recordTimestamp(record: Record<string, unknown>): string {
  const raw = record.updated_at ?? record._sync_updated_at ?? record.created_at ?? '';
  return typeof raw === 'string' ? raw : '';
}

function findDifferingFields(
  localRec: Record<string, unknown>,
  remoteRec: Record<string, unknown>,
): string[] {
  const keys = new Set([...Object.keys(localRec), ...Object.keys(remoteRec)]);
  const diffs: string[] = [];
  for (const key of keys) {
    if (IGNORED_DIFF_KEYS.has(key)) continue;
    if (JSON.stringify(localRec[key] ?? null) !== JSON.stringify(remoteRec[key] ?? null)) {
      diffs.push(key);
    }
  }
  return diffs.sort();
}

function nextIntegerId(rows: Record<string, unknown>[]): number {
  let max = 0;
  for (const r of rows) {
    const n = Number(r.id);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max + 1;
}

function cloneState(state: DatabaseState): DatabaseState {
  return JSON.parse(JSON.stringify(state)) as DatabaseState;
}

function shortDeviceTag(deviceId: string): string {
  const cleaned = (deviceId || 'dev').replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.length > 12 ? cleaned.slice(0, 12) : (cleaned || 'dev');
}

function mergeFinancialAppends(
  collection: keyof DatabaseState,
  localRows: Record<string, unknown>[],
  remoteRows: Record<string, unknown>[],
  storeId: number,
  remoteDeviceId: string,
  nowIso: string,
  conflicts: DriveConflictRecord[],
  newConflicts: DriveConflictRecord[],
  localDeviceId: string,
  saleIdRemap?: Map<number, number>,
): { rows: Record<string, unknown>[]; added: number; skipped: number; remappedSaleIds: Map<number, number> } {
  const out = localRows.map((r) => ({ ...r }));
  const byKey = new Map<string, Record<string, unknown>>();
  for (const row of out) {
    byKey.set(stableRecordIdentity(collection, row), row);
  }

  let added = 0;
  let skipped = 0;
  const remappedSaleIds = new Map<number, number>();
  const usedIds = new Set<number>(
    out.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0),
  );

  for (const remote of remoteRows) {
    // Strict store isolation — never import another store's record.
    if (remote.store_id !== undefined && Number(remote.store_id) !== storeId) {
      skipped += 1;
      continue;
    }

    const key = stableRecordIdentity(collection, remote);
    const existing = byKey.get(key);
    if (existing) {
      // Exact duplicate (idempotent replay) → skip safely with zero double-counting.
      if (stableContentSignature(existing) === stableContentSignature(remote)) {
        skipped += 1;
        continue;
      }
      // Same identity on immutable financial row but different payload → flag conflict, NEVER overwrite silently!
      const differingFields = findDifferingFields(existing, remote);
      if (differingFields.length > 0) {
        const conflictId = `fin:${collection}:${key}:${differingFields.join(',')}`;
        if (!conflicts.some((c) => c.conflict_id === conflictId)) {
          const conflict: DriveConflictRecord = {
            conflict_id: conflictId,
            entity: collection as DriveConflictEntity,
            store_id: storeId,
            record_id: key,
            local_device_id: localDeviceId,
            remote_device_id: remoteDeviceId,
            local_updated_at: recordTimestamp(existing),
            remote_updated_at: recordTimestamp(remote),
            differing_fields: differingFields,
            local_snapshot: { ...existing },
            remote_snapshot: { ...remote },
            detected_at: nowIso,
            status: 'pending',
          };
          conflicts.push(conflict);
          newConflicts.push(conflict);
        }
      }
      skipped += 1;
      continue;
    }

    const cloned = { ...remote };
    // Remap child sale_items.sale_id when its parent remote sale collided and was safely assigned a new id.
    if (collection === 'sale_items' && saleIdRemap && saleIdRemap.size > 0) {
      const parentSaleId = Number(cloned.sale_id);
      if (Number.isInteger(parentSaleId) && saleIdRemap.has(parentSaleId)) {
        cloned.sale_id = saleIdRemap.get(parentSaleId);
      }
    }
    const numericId = Number(cloned.id);
    if (Number.isInteger(numericId) && numericId > 0 && usedIds.has(numericId)) {
      // Different sync_id/event_id colliding on local integer id across two devices → keep BOTH, remap & log conflict!
      const newId = nextIntegerId(out);
      cloned.id = newId;
      cloned.origin_device_id = cloned.origin_device_id || remoteDeviceId;
      cloned.origin_local_id = numericId;
      if (collection === 'sales') {
        cloned.display_ref = `DUP-${shortDeviceTag(remoteDeviceId)}-${numericId}`;
        remappedSaleIds.set(numericId, newId);
        const existingLocalSale = out.find((r) => Number(r.id) === numericId);
        const conflictId = `sales:id_collision:${remoteDeviceId}:${numericId}:${key}`;
        if (existingLocalSale && !conflicts.some((c) => c.conflict_id === conflictId)) {
          const conflict: DriveConflictRecord = {
            conflict_id: conflictId,
            entity: 'sales',
            store_id: storeId,
            record_id: String(numericId),
            local_device_id: localDeviceId,
            remote_device_id: remoteDeviceId,
            local_updated_at: recordTimestamp(existingLocalSale),
            remote_updated_at: recordTimestamp(remote),
            differing_fields: ['id', 'sync_id'],
            local_snapshot: { ...existingLocalSale },
            remote_snapshot: { ...cloned },
            detected_at: nowIso,
            status: 'pending',
          };
          conflicts.push(conflict);
          newConflicts.push(conflict);
        }
      }
      usedIds.add(newId);
    } else if (Number.isInteger(numericId) && numericId > 0) {
      usedIds.add(numericId);
    }
    out.push(cloned);
    byKey.set(key, cloned);
    added += 1;
  }

  return { rows: out, added, skipped, remappedSaleIds };
}

/**
 * Re-computes whether merging remote rows into local state preserved every local financial record
 * and did not unexpectedly lose or double-count transactions.
 */
function verifyMergedBalances(
  localBalances: BackupBalancesSummary,
  mergedBalances: BackupBalancesSummary,
  addedSalesCount: number,
  addedPaymentsCount: number,
  addedExpensesCount: number,
  addedReturnsCount: number,
): { verified: boolean; errors: string[] } {
  const errors: string[] = [];
  if (addedSalesCount === 0 && Math.abs(mergedBalances.totalSalesAmount - localBalances.totalSalesAmount) > 0.01) {
    errors.push('تغير إجمالي المبيعات رغم عدم إضافة فواتير جديدة.');
  }
  if (addedPaymentsCount === 0 && Math.abs(mergedBalances.totalPaymentsAmount - localBalances.totalPaymentsAmount) > 0.01) {
    errors.push('تغير إجمالي المدفوعات رغم عدم إضافة دفعات جديدة.');
  }
  if (addedExpensesCount === 0 && Math.abs(mergedBalances.totalExpensesAmount - localBalances.totalExpensesAmount) > 0.01) {
    errors.push('تغير إجمالي المصروفات رغم عدم إضافة مصروفات جديدة.');
  }
  if (addedReturnsCount === 0 && Math.abs(mergedBalances.totalReturnsAmount - localBalances.totalReturnsAmount) > 0.01) {
    errors.push('تغير إجمالي المرتجعات رغم عدم إضافة مرتجعات جديدة.');
  }
  if (mergedBalances.totalSalesAmount + 0.01 < localBalances.totalSalesAmount) {
    errors.push('انخفض إجمالي المبيعات بعد الدمج؛ تم رفض الاعتماد التلقائي.');
  }
  return { verified: errors.length === 0, errors };
}

/**
 * Safely merges a remote Google Drive snapshot into local state without losing local operations,
 * without duplicating financial rows, and preserving any divergent edits in drive_conflicts.
 */
export function mergeDriveSnapshotsSafely(
  localState: DatabaseState,
  remoteState: DatabaseState,
  options: DriveMergeOptions,
): DriveMergeResult {
  const nowIso = options.nowIso || new Date().toISOString();
  const merged = cloneState(localState);
  const localBalances = computeBackupBalances(localState);
  const remoteBalances = computeBackupBalances(remoteState);
  const conflicts: DriveConflictRecord[] = [...(options.existingConflicts || [])];
  const newConflicts: DriveConflictRecord[] = [];
  const addedCounts: Record<string, number> = {};
  const skippedDuplicates: Record<string, number> = {};

  // 1) Merge immutable append-only financial collections (no silent overwrite, no double counting).
  let remappedSaleIds = new Map<number, number>();
  for (const collection of APPEND_ONLY_FINANCIAL_COLLECTIONS) {
    const localRows = asArray(merged, collection);
    const remoteRows = asArray(remoteState, collection);
    if (remoteRows.length === 0) continue;

    const result = mergeFinancialAppends(
      collection,
      localRows,
      remoteRows,
      options.storeId,
      options.remoteDeviceId,
      nowIso,
      conflicts,
      newConflicts,
      options.localDeviceId,
      collection === 'sale_items' ? remappedSaleIds : undefined,
    );
    if (collection === 'sales') {
      remappedSaleIds = result.remappedSaleIds;
    }
    (merged as unknown as Record<string, unknown>)[collection] = result.rows;
    addedCounts[collection] = result.added;
    skippedDuplicates[collection] = result.skipped;
  }

  // 2) Merge mutable master-data collections with conflict preservation (never silently overwrite).
  for (const collection of ['products', 'customers', 'customer_payment_plans', 'quick_products'] as const) {
    const localRows = asArray(merged, collection);
    const remoteRows = asArray(remoteState, collection);
    if (remoteRows.length === 0) continue;

    const byKey = new Map<string, Record<string, unknown>>();
    const byIntegerId = new Map<number, Record<string, unknown>>();
    for (const row of localRows) {
      byKey.set(stableRecordIdentity(collection, row), row);
      const nId = Number(row.id);
      if (collection !== 'quick_products' && Number.isInteger(nId) && nId > 0) {
        byIntegerId.set(nId, row);
      }
    }

    let added = 0;
    let skipped = 0;

    for (const remote of remoteRows) {
      if (remote.store_id !== undefined && Number(remote.store_id) !== options.storeId) {
        skipped += 1;
        continue;
      }
      const key = stableRecordIdentity(collection, remote);
      const existing = byKey.get(key);
      if (!existing) {
        const remoteIntId = Number(remote.id);
        if (collection !== 'quick_products' && Number.isInteger(remoteIntId) && remoteIntId > 0 && byIntegerId.has(remoteIntId)) {
          // Different sync_id colliding on the same primary integer id — preserve local record & log conflict (NEVER create duplicate PK!).
          const localConflictRow = byIntegerId.get(remoteIntId)!;
          const differingFields = findDifferingFields(localConflictRow, remote);
          const conflictId = `${collection}:id_collision:${remoteIntId}:${key}`;
          if (!conflicts.some((c) => c.conflict_id === conflictId)) {
            const conflict: DriveConflictRecord = {
              conflict_id: conflictId,
              entity: collection,
              store_id: options.storeId,
              record_id: String(remoteIntId),
              local_device_id: options.localDeviceId,
              remote_device_id: options.remoteDeviceId,
              local_updated_at: recordTimestamp(localConflictRow),
              remote_updated_at: recordTimestamp(remote),
              differing_fields: differingFields.length > 0 ? differingFields : ['sync_id'],
              local_snapshot: { ...localConflictRow },
              remote_snapshot: { ...remote },
              detected_at: nowIso,
              status: 'pending',
            };
            conflicts.push(conflict);
            newConflicts.push(conflict);
          }
          skipped += 1;
          continue;
        }
        const clonedRemote = { ...remote };
        localRows.push(clonedRemote);
        byKey.set(key, clonedRemote);
        if (collection !== 'quick_products' && Number.isInteger(remoteIntId) && remoteIntId > 0) {
          byIntegerId.set(remoteIntId, clonedRemote);
        }
        added += 1;
        continue;
      }

      const differingFields = findDifferingFields(existing, remote);
      if (differingFields.length === 0) {
        skipped += 1;
        continue;
      }

      // Same record modified differently across devices → KEEP local value intact & record conflict!
      const conflictId = `${collection}:${key}:${differingFields.join(',')}`;
      if (!conflicts.some((c) => c.conflict_id === conflictId)) {
        const conflict: DriveConflictRecord = {
          conflict_id: conflictId,
          entity: collection,
          store_id: options.storeId,
          record_id: key,
          local_device_id: options.localDeviceId,
          remote_device_id: options.remoteDeviceId,
          local_updated_at: recordTimestamp(existing),
          remote_updated_at: recordTimestamp(remote),
          differing_fields: differingFields,
          local_snapshot: { ...existing },
          remote_snapshot: { ...remote },
          detected_at: nowIso,
          status: 'pending',
        };
        conflicts.push(conflict);
        newConflicts.push(conflict);
      }
      skipped += 1;
    }

    (merged as unknown as Record<string, unknown>)[collection] = localRows;
    addedCounts[collection] = added;
    skippedDuplicates[collection] = skipped;
  }

  // 3) Union remaining non-credential auxiliary collections safely without deleting local records.
  const auxCollections: ReadonlyArray<keyof DatabaseState> = [
    'subscription_packages',
    'parked_sales',
    'customer_communications',
    'customer_merge_records',
    'share_outbox',
    'store_notifications',
    'sync_tombstones',
  ];
  for (const collection of auxCollections) {
    const localRows = asArray(merged, collection);
    const remoteRows = asArray(remoteState, collection);
    if (remoteRows.length === 0) continue;
    const seen = new Set(localRows.map((r) => stableRecordIdentity(collection, r)));
    const seenIds = new Set(
      collection === 'sync_tombstones'
        ? []
        : localRows
            .map((r) => (r.id === undefined || r.id === null ? '' : String(r.id).trim()))
            .filter(Boolean),
    );
    let added = 0;
    let skipped = 0;
    for (const remote of remoteRows) {
      if (collection !== 'subscription_packages' && remote.store_id !== undefined && Number(remote.store_id) !== options.storeId) {
        skipped += 1;
        continue;
      }
      const key = stableRecordIdentity(collection, remote);
      const rawId = collection === 'sync_tombstones' || remote.id === undefined || remote.id === null
        ? ''
        : String(remote.id).trim();
      if (seen.has(key) || (rawId && seenIds.has(rawId))) {
        skipped += 1;
        continue;
      }
      const cloned = { ...remote };
      localRows.push(cloned);
      seen.add(key);
      if (rawId) seenIds.add(rawId);
      added += 1;
    }
    (merged as unknown as Record<string, unknown>)[collection] = localRows;
    addedCounts[collection] = added;
    skippedDuplicates[collection] = skipped;
  }

  // Never import credentials from remote users; keep local users array intact.
  const mergedBalances = computeBackupBalances(merged);
  const balanceCheck = verifyMergedBalances(
    localBalances,
    mergedBalances,
    addedCounts.sales || 0,
    addedCounts.customer_payments || 0,
    addedCounts.expenses || 0,
    addedCounts.returns || 0,
  );

  return {
    mergedState: balanceCheck.verified ? merged : localState,
    addedCounts,
    skippedDuplicates,
    conflicts,
    newConflicts,
    localBalances,
    remoteBalances,
    mergedBalances,
    verified: balanceCheck.verified,
    verificationErrors: balanceCheck.errors,
  };
}

/** Applies an explicit user decision ('local' or 'remote') to a single conflict record. */
export function applyConflictResolution(
  state: DatabaseState,
  conflict: DriveConflictRecord,
  choice: 'local' | 'remote',
  nowIso: string = new Date().toISOString(),
): { nextState: DatabaseState; resolvedConflict: DriveConflictRecord } {
  const nextState = cloneState(state);
  const entity = conflict.entity;
  const isImmutableFinancial = (APPEND_ONLY_FINANCIAL_COLLECTIONS as ReadonlyArray<string>).includes(entity);
  if (choice === 'remote' && entity !== 'store_preferences' && !isImmutableFinancial) {
    const rows = asArray(nextState, entity);
    const idx = rows.findIndex((r) => stableRecordIdentity(entity, r) === conflict.record_id);
    if (idx >= 0) {
      rows[idx] = { ...rows[idx], ...conflict.remote_snapshot, updated_at: nowIso };
    } else {
      rows.push({ ...conflict.remote_snapshot, updated_at: nowIso });
    }
    (nextState as unknown as Record<string, unknown>)[entity] = rows;
  }

  return {
    nextState,
    resolvedConflict: {
      ...conflict,
      status: choice === 'remote' ? 'resolved_remote' : 'resolved_local',
      resolved_at: nowIso,
    },
  };
}
