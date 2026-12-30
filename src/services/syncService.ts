import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { db } from '../db/sqlite-simulation.ts';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';
import { supabase } from '../supabaseClient.ts';
import { syncCloudStoreNotifications } from './notificationsService.ts';

type Entity =
  | 'product'
  | 'customer'
  | 'sale'
  | 'sale_item'
  | 'return'
  | 'expense'
  | 'quick_product'
  | 'store_preferences'
  | 'customer_payment'
  | 'customer_ledger'
  | 'customer_credit_transaction'
  | 'customer_payment_plan'
  | 'customer_communication'
  | 'customer_merge'
  | 'drawer_shift';

export type SyncRow = {
  store_id: string;
  entity: Entity;
  record_id: string;
  record_data: Record<string, unknown>;
  device_id: string;
  updated_at?: string;
  deleted_at?: string | null;
};

/**
 * Local-First Architecture (v1.5.0):
 * Daily store operations stay strictly in local SQLite.
 * Backups & full restores run exclusively through Google Drive v3.
 * Supabase is reserved for Auth, Subscriptions, Admin Owner & FCM Push.
 * Flip to false only if reverting to legacy operational sync (legacy tables preserved intact).
 */
export const OPERATIONAL_SYNC_DISABLED = true;

export type SyncResult = {
  uploaded: number;
  downloaded: number;
  queuedRemaining: number;
  incremental: boolean;
  completedAt: string;
};

export type OfflineQueueItem = {
  idempotencyKey: string;
  entity: Entity;
  recordId: string;
  updatedAt: string;
  attempts: number;
};

export type StoreStorageUsageReport = {
  source: 'supabase_rpc' | 'local_estimate';
  syncRows: number;
  syncBytes: number;
  backupRows: number;
  backupBytes: number;
  totalBytes: number;
  quotaBytes: number;
  usagePercent: number;
  level: 'ok' | 'warning' | 'high' | 'critical';
  warningAr?: string;
};

export const SUPABASE_FREE_TIER_BYTES = 1024 * 1024 * 1024; // 1 GB reference threshold

export const ENTITY_SYNC_ORDER: Record<Entity, number> = {
  product: 1,
  customer: 2,
  sale: 3,
  sale_item: 4,
  return: 5,
  expense: 6,
  customer_payment: 7,
  customer_ledger: 8,
  customer_credit_transaction: 9,
  customer_payment_plan: 10,
  customer_communication: 11,
  customer_merge: 12,
  drawer_shift: 13,
  quick_product: 14,
  store_preferences: 15,
};

const getUuid = () => {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  throw new Error('هذا الجهاز لا يدعم إنشاء معرّفات آمنة للمزامنة.');
};

const idFor = (row: { sync_id?: string }) => row.sync_id || getUuid();
const chunk = <T,>(rows: T[], size: number) =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
const numericId = (value: unknown, fallback: number) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const syncTime = (data: Record<string, unknown>, fallback?: string) =>
  String(data._sync_updated_at || fallback || '1970-01-01T00:00:00.000Z');

/**
 * Strips undefined/null/empty optional fields to shrink Supabase JSONB storage and egress.
 * Preserves explicit false/0 values and required relation pointers.
 */
export function compactRecordData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (key !== '_customer_sync_id' && key !== '_sale_sync_id' && key !== '_product_sync_id' && value === null) continue;
    if (value === '' && (key === 'notes' || key === 'reference' || key === 'payee' || key === 'sku' || key === 'storage_location' || key === 'image_url' || key === 'phone_secondary' || key === 'address')) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

/**
 * Exponential backoff with bounded jitter to avoid thundering-herd retries on flaky mobile networks.
 */
export function computeSyncBackoffMs(retryCount: number, randomFn: () => number = Math.random): number {
  const safeRetries = Math.max(0, Math.min(8, Math.floor(retryCount)));
  const base = 5_000; // 5s
  const max = 300_000; // 5m cap
  const exp = Math.min(max, base * Math.pow(2, safeRetries));
  const jitter = Math.floor(randomFn() * Math.min(exp * 0.25, 15_000));
  return Math.min(max, exp + jitter);
}

export function isWifiOnlyBlocked(): boolean {
  const prefs = db.getSharedPreferences();
  if (!prefs.sync_wifi_only) return false;
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as unknown as { connection?: { type?: string; effectiveType?: string } }).connection;
  if (!conn || !conn.type) return false;
  return conn.type === 'cellular';
}

export function sortRowsByDependencyOrder(rows: SyncRow[]): SyncRow[] {
  return [...rows].sort((a, b) => {
    const orderDiff = (ENTITY_SYNC_ORDER[a.entity] ?? 99) - (ENTITY_SYNC_ORDER[b.entity] ?? 99);
    if (orderDiff !== 0) return orderDiff;
    return syncTime(a.record_data, a.updated_at).localeCompare(syncTime(b.record_data, b.updated_at));
  });
}

export function loadOfflineSyncQueue(prefs: SharedPreferences = db.getSharedPreferences()): OfflineQueueItem[] {
  if (!prefs.offline_sync_queue_json) return [];
  try {
    const parsed = JSON.parse(prefs.offline_sync_queue_json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineQueueItem =>
        Boolean(item) &&
        typeof item.idempotencyKey === 'string' &&
        typeof item.entity === 'string' &&
        typeof item.recordId === 'string',
    );
  } catch {
    return [];
  }
}

export function saveOfflineSyncQueue(queue: OfflineQueueItem[]): void {
  const deduped = new Map<string, OfflineQueueItem>();
  for (const item of queue) {
    const existing = deduped.get(item.idempotencyKey);
    if (!existing || item.updatedAt >= existing.updatedAt) {
      deduped.set(item.idempotencyKey, item);
    }
  }
  const list = Array.from(deduped.values()).slice(-5000);
  db.saveSharedPreferences({ offline_sync_queue_json: JSON.stringify(list) });
}

export function enqueueOfflineMutations(rows: SyncRow[], currentQueue: OfflineQueueItem[] = loadOfflineSyncQueue()): OfflineQueueItem[] {
  const map = new Map(currentQueue.map((item) => [item.idempotencyKey, item]));
  for (const row of rows) {
    const idempotencyKey = `${row.entity}:${row.record_id}`;
    const updatedAt = syncTime(row.record_data, row.updated_at);
    const prev = map.get(idempotencyKey);
    map.set(idempotencyKey, {
      idempotencyKey,
      entity: row.entity,
      recordId: row.record_id,
      updatedAt: prev && prev.updatedAt > updatedAt ? prev.updatedAt : updatedAt,
      attempts: prev ? prev.attempts + 1 : 0,
    });
  }
  const merged = Array.from(map.values());
  saveOfflineSyncQueue(merged);
  return merged;
}

function attachSyncIds(state: DatabaseState, storeId: number): boolean {
  let changed = false;
  for (const entity of [
    'products',
    'customers',
    'sales',
    'sale_items',
    'returns',
    'expenses',
    'customer_payments',
    'customer_ledger',
    'customer_credit_transactions',
    'customer_payment_plans',
    'customer_communications',
    'customer_merge_records',
    'drawer_shifts',
  ] as const) {
    const list = (state[entity] || []) as Array<{ sync_id?: string; store_id?: number }>;
    for (const row of list) {
      if ((row.store_id === undefined || row.store_id === storeId) && !row.sync_id) {
        row.sync_id = getUuid();
        changed = true;
      }
    }
  }
  const quick = state.quick_products || [];
  for (const row of quick) {
    if (row.store_id === storeId && !row.sync_id) {
      row.sync_id = getUuid();
      changed = true;
    }
  }
  return changed;
}

export function buildRows(
  state: DatabaseState,
  preferences: SharedPreferences,
  cloudStoreId: string,
  localStoreId: number,
  deviceId: string,
): SyncRow[] {
  const productSync = new Map(state.products.map((x) => [x.id, x.sync_id!]));
  const customerSync = new Map(state.customers.map((x) => [x.id, x.sync_id!]));
  const saleSync = new Map(state.sales.map((x) => [x.id, x.sync_id!]));
  const rows: SyncRow[] = [];
  const append = (entity: Entity, syncId: string, data: Record<string, unknown>) => {
    const updatedAt = syncTime(data, new Date().toISOString());
    const compacted = compactRecordData({ ...data, _sync_updated_at: updatedAt });
    rows.push({
      store_id: cloudStoreId,
      entity,
      record_id: syncId,
      record_data: compacted,
      device_id: deviceId,
      updated_at: updatedAt,
    });
  };

  for (const row of state.products.filter((x) => x.store_id === localStoreId)) {
    append('product', row.sync_id!, { ...row, store_id: localStoreId });
  }
  for (const row of state.customers.filter((x) => x.store_id === localStoreId)) {
    append('customer', row.sync_id!, { ...row, store_id: localStoreId });
  }
  for (const row of state.sales.filter((x) => x.store_id === localStoreId)) {
    append('sale', row.sync_id!, {
      ...row,
      _customer_sync_id: row.customer_id ? customerSync.get(row.customer_id) || null : null,
    });
  }
  for (const row of state.sale_items.filter((x) => saleSync.has(x.sale_id))) {
    append('sale_item', row.sync_id!, {
      ...row,
      _sale_sync_id: saleSync.get(row.sale_id) || null,
      _product_sync_id: productSync.get(row.product_id) || null,
    });
  }
  for (const row of state.returns.filter((x) => x.store_id === localStoreId)) {
    append('return', row.sync_id!, {
      ...row,
      _sale_sync_id: row.sale_id ? saleSync.get(row.sale_id) || null : null,
      _product_sync_id: productSync.get(row.product_id) || null,
      _customer_sync_id: row.customer_id ? customerSync.get(row.customer_id) || null : null,
    });
  }
  for (const row of (state.expenses || []).filter((x) => x.store_id === localStoreId)) {
    append('expense', row.sync_id!, { ...row });
  }
  for (const row of (state.customer_payments || []).filter((x) => x.store_id === localStoreId)) {
    append('customer_payment', row.sync_id || idFor(row), {
      ...row,
      _customer_sync_id: row.customer_id ? customerSync.get(row.customer_id) || null : null,
    });
  }
  for (const row of (state.customer_credit_transactions || []).filter((x) => x.store_id === localStoreId)) {
    append('customer_credit_transaction', row.sync_id || row.idempotency_key || idFor(row), { ...row });
  }
  for (const row of (state.customer_ledger || []).filter((x) => x.store_id === localStoreId)) {
    append('customer_ledger', row.sync_id || idFor(row), {
      ...row,
      _customer_sync_id: row.customer_id ? customerSync.get(row.customer_id) || null : null,
    });
  }
  for (const row of (state.customer_payment_plans || []).filter((x) => x.store_id === localStoreId)) {
    append('customer_payment_plan', row.sync_id || idFor(row), {
      ...row,
      _customer_sync_id: row.customer_id ? customerSync.get(row.customer_id) || null : null,
    });
  }
  for (const row of (state.customer_communications || []).filter((x) => x.store_id === localStoreId)) {
    append('customer_communication', row.sync_id || idFor(row), {
      ...row,
      _customer_sync_id: row.customer_id ? customerSync.get(row.customer_id) || null : null,
    });
  }
  for (const row of (state.customer_merge_records || []).filter((x) => x.store_id === localStoreId)) {
    append('customer_merge', row.sync_id || idFor(row), { ...row });
  }
  for (const row of (state.drawer_shifts || []).filter((x) => x.store_id === localStoreId)) {
    append('drawer_shift', row.sync_id || idFor(row), { ...row });
  }
  for (const row of (state.quick_products || []).filter((x) => x.store_id === localStoreId)) {
    append('quick_product', row.sync_id!, {
      ...row,
      _product_sync_id: productSync.get(row.product_id) || null,
    });
  }

  const preferenceId = preferences.store_preferences_sync_id || getUuid();
  const preferenceRecord = {
    currency_symbol: preferences.currency_symbol || 'ر.ي',
    receipt_footer: preferences.receipt_footer || '',
    receipt_width_mm: preferences.receipt_width_mm || '80',
    low_stock_alerts_enabled: preferences.low_stock_alerts_enabled !== false,
  };
  const liveKeys = new Set(rows.map((row) => `${row.entity}:${row.record_id}`));
  for (const tombstone of (state.sync_tombstones || []).filter((row) => row.store_id === localStoreId)) {
    const key = `${tombstone.entity}:${tombstone.sync_id}`;
    if (liveKeys.has(key)) continue;
    rows.push({
      store_id: cloudStoreId,
      entity: tombstone.entity,
      record_id: tombstone.sync_id,
      record_data: { _sync_updated_at: tombstone.deleted_at },
      device_id: deviceId,
      updated_at: tombstone.deleted_at,
      deleted_at: tombstone.deleted_at,
    });
  }
  append('store_preferences', preferenceId, {
    ...preferenceRecord,
    _sync_updated_at: preferences.store_preferences_updated_at || '1970-01-01T00:00:00.000Z',
  });
  return sortRowsByDependencyOrder(rows);
}

export function mergeRemote(state: DatabaseState, remoteRows: SyncRow[], localStoreId: number) {
  const byEntity = new Map<Entity, SyncRow[]>();
  for (const row of remoteRows) {
    const list = byEntity.get(row.entity);
    if (list) list.push(row);
    else byEntity.set(row.entity, [row]);
  }
  const productMap = new Map<string, number>();
  const customerMap = new Map<string, number>();
  const saleMap = new Map<string, number>();
  const nextId = (items: Array<{ id: number }>) => items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;

  const applyRemoteTombstones = <T extends { sync_id?: string; store_id?: number }>(local: T[], remote: SyncRow[]) => {
    const deletedAtById = new Map(remote.filter((row) => row.deleted_at).map((row) => [row.record_id, String(row.deleted_at)]));
    if (!deletedAtById.size) return;
    const retained = local.filter((row) => {
      if (row.store_id !== localStoreId) return true;
      const deletedAt = deletedAtById.get(String(row.sync_id || ''));
      if (!deletedAt) return true;
      const localUpdatedAt = Date.parse(syncTime(row as Record<string, unknown>)) || 0;
      return (Date.parse(deletedAt) || 0) < localUpdatedAt;
    });
    local.splice(0, local.length, ...retained);
  };

  const mergeEntity = <T extends { id: number; sync_id?: string; store_id?: number }>(
    local: T[],
    remote: SyncRow[],
    map: Map<string, number>,
    kind: 'product' | 'customer' | 'sale',
  ) => {
    applyRemoteTombstones(local, remote);
    const index = new Map<string | undefined, number>();
    local.forEach((row, i) => {
      if (row.store_id === localStoreId) index.set(row.sync_id, i);
    });
    for (const remoteRow of remote) {
      if (remoteRow.deleted_at) continue;
      const data = remoteRow.record_data || {};
      const syncId = remoteRow.record_id;
      const existingIndex = index.get(syncId);
      const existing = existingIndex === undefined ? undefined : local[existingIndex];
      const id = existing?.id ?? nextId(local);
      const remoteIsNewer = !existing || syncTime(data, remoteRow.updated_at) > syncTime(existing as Record<string, unknown>);
      if (existing && !remoteIsNewer) {
        map.set(syncId, id);
        continue;
      }
      const merged = { ...data, id, sync_id: syncId, store_id: localStoreId } as T;
      if (kind === 'sale') {
        const customerSyncId = String(data._customer_sync_id || '');
        (merged as Record<string, unknown>).customer_id = customerSyncId ? customerMap.get(customerSyncId) ?? null : null;
      }
      if (existingIndex === undefined) {
        local.push(merged);
        index.set(syncId, local.length - 1);
      } else {
        local[existingIndex] = merged;
      }
      map.set(syncId, id);
    }
  };

  mergeEntity(state.products as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('product') || [], productMap, 'product');
  mergeEntity(state.customers as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('customer') || [], customerMap, 'customer');
  mergeEntity(state.sales as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('sale') || [], saleMap, 'sale');

  const mergeDependent = <T extends { id: number; sync_id?: string; store_id?: number }>(
    local: T[],
    remote: SyncRow[],
    setRelations: (record: Record<string, unknown>) => void,
  ) => {
    applyRemoteTombstones(local, remote);
    const index = new Map<string | undefined, number>();
    local.forEach((row, i) => {
      if (row.store_id === localStoreId) index.set(row.sync_id, i);
    });
    for (const remoteRow of remote) {
      if (remoteRow.deleted_at) continue;
      const data = { ...remoteRow.record_data };
      setRelations(data);
      const syncId = remoteRow.record_id;
      const existingIndex = index.get(syncId);
      const existing = existingIndex === undefined ? undefined : local[existingIndex];
      const remoteIsNewer = !existing || syncTime(data, remoteRow.updated_at) > syncTime(existing as Record<string, unknown>);
      if (existing && !remoteIsNewer) continue;
      const merged = { ...data, id: existing?.id ?? nextId(local), sync_id: syncId, store_id: localStoreId } as T;
      if (existingIndex === undefined) {
        local.push(merged);
        index.set(syncId, local.length - 1);
      } else {
        local[existingIndex] = merged;
      }
    }
  };

  mergeDependent(state.sale_items as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('sale_item') || [], (data) => {
    data.sale_id = saleMap.get(String(data._sale_sync_id || '')) ?? numericId(data.sale_id, 0);
    data.product_id = productMap.get(String(data._product_sync_id || '')) ?? numericId(data.product_id, 0);
    delete data._sale_sync_id;
    delete data._product_sync_id;
  });
  mergeDependent(state.returns as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('return') || [], (data) => {
    data.sale_id = data._sale_sync_id ? saleMap.get(String(data._sale_sync_id)) ?? null : null;
    data.product_id = productMap.get(String(data._product_sync_id || '')) ?? numericId(data.product_id, 0);
    data.customer_id = data._customer_sync_id ? customerMap.get(String(data._customer_sync_id)) ?? null : null;
    delete data._sale_sync_id;
    delete data._product_sync_id;
    delete data._customer_sync_id;
  });
  mergeDependent((state.expenses || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('expense') || [], () => {});
  mergeDependent((state.customer_payments || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('customer_payment') || [], (data) => {
    data.customer_id = data._customer_sync_id ? customerMap.get(String(data._customer_sync_id)) ?? null : null;
    delete data._customer_sync_id;
  });
  mergeDependent((state.customer_credit_transactions || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('customer_credit_transaction') || [], () => {});
  mergeDependent((state.customer_ledger || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('customer_ledger') || [], (data) => {
    data.customer_id = data._customer_sync_id ? customerMap.get(String(data._customer_sync_id)) ?? null : null;
    delete data._customer_sync_id;
  });
  mergeDependent((state.customer_payment_plans || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('customer_payment_plan') || [], (data) => {
    data.customer_id = data._customer_sync_id ? customerMap.get(String(data._customer_sync_id)) ?? null : null;
    delete data._customer_sync_id;
  });
  mergeDependent((state.customer_communications || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('customer_communication') || [], (data) => {
    data.customer_id = data._customer_sync_id ? customerMap.get(String(data._customer_sync_id)) ?? null : null;
    delete data._customer_sync_id;
  });
  mergeDependent((state.customer_merge_records || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('customer_merge') || [], () => {});
  mergeDependent((state.drawer_shifts || []) as Array<{ id: number; sync_id?: string; store_id?: number }>, byEntity.get('drawer_shift') || [], () => {});

  const quickLocal = state.quick_products || [];
  applyRemoteTombstones(quickLocal, byEntity.get('quick_product') || []);
  const quickByCompositeKey = new Map<string, number>();
  const quickBySyncId = new Map<string, number>();
  const productSyncToLocalId = new Map<string, number>(productMap);
  for (const prod of state.products) {
    if (prod.store_id === localStoreId && prod.sync_id) {
      productSyncToLocalId.set(prod.sync_id, prod.id);
    }
  }
  const existingProductIds = new Set(
    state.products.filter((p) => p.store_id === localStoreId).map((p) => p.id),
  );
  quickLocal.forEach((row, i) => {
    if (row.store_id !== localStoreId) return;
    const pid = Number(row.product_id);
    if (Number.isInteger(pid) && pid > 0) {
      quickByCompositeKey.set(`${localStoreId}:${pid}`, i);
    }
    if (row.sync_id) quickBySyncId.set(row.sync_id, i);
  });
  for (const remoteRow of byEntity.get('quick_product') || []) {
    if (remoteRow.deleted_at) continue;
    const data = remoteRow.record_data || {};
    const syncId = remoteRow.record_id;
    const remoteProductSyncId = typeof data._product_sync_id === 'string' && data._product_sync_id.trim()
      ? data._product_sync_id.trim()
      : '';
    let productId: number | undefined;
    if (remoteProductSyncId && productSyncToLocalId.has(remoteProductSyncId)) {
      productId = productSyncToLocalId.get(remoteProductSyncId);
    } else if (!remoteProductSyncId) {
      const fallback = numericId(data.product_id, 0);
      if (Number.isInteger(fallback) && fallback > 0) {
        productId = fallback;
      }
    } else {
      const fallback = numericId(data.product_id, 0);
      if (Number.isInteger(fallback) && fallback > 0 && existingProductIds.has(fallback)) {
        productId = fallback;
      }
    }
    if (!productId || !Number.isInteger(productId) || productId <= 0) continue;

    const compositeKey = `${localStoreId}:${productId}`;
    const remoteTs = syncTime(data, remoteRow.updated_at);
    const merged: { store_id: number; product_id: number; sync_id: string; _sync_updated_at?: string } = {
      store_id: localStoreId,
      product_id: productId,
      sync_id: syncId,
      _sync_updated_at: remoteTs,
    };
    const compositeIdx = quickByCompositeKey.get(compositeKey);
    const syncIdx = quickBySyncId.get(syncId);
    const oldIndex = compositeIdx !== undefined ? compositeIdx : syncIdx;
    if (oldIndex === undefined) {
      quickLocal.push(merged);
      const newIdx = quickLocal.length - 1;
      quickByCompositeKey.set(compositeKey, newIdx);
      quickBySyncId.set(syncId, newIdx);
    } else {
      const existing = quickLocal[oldIndex] as Record<string, unknown>;
      const existingTs = syncTime(existing);
      const existingSyncId = typeof existing.sync_id === 'string' ? existing.sync_id : '';
      // Always keep a single row per (store_id, product_id); prefer the newer record (tie-break deterministically).
      const shouldReplace =
        remoteTs > existingTs ||
        (remoteTs === existingTs && (!existingSyncId || syncId.localeCompare(existingSyncId) < 0));
      if (shouldReplace) {
        const oldPid = Number(existing.product_id);
        if (Number.isInteger(oldPid) && oldPid > 0 && oldPid !== productId) {
          quickByCompositeKey.delete(`${localStoreId}:${oldPid}`);
        }
        quickLocal[oldIndex] = merged;
        quickByCompositeKey.set(compositeKey, oldIndex);
        quickBySyncId.set(syncId, oldIndex);
      }
    }
  }
  state.quick_products = quickLocal;

  const prefRow = (byEntity.get('store_preferences') || []).sort((a, b) =>
    syncTime(b.record_data, b.updated_at).localeCompare(syncTime(a.record_data, a.updated_at)),
  )[0];
  return prefRow && syncTime(prefRow.record_data, prefRow.updated_at) > (db.getSharedPreferences().store_preferences_updated_at || '')
    ? { ...prefRow.record_data, _sync_updated_at: syncTime(prefRow.record_data, prefRow.updated_at) }
    : undefined;
}

export function evaluateStorageQuotaStatus(totalBytes: number, quotaBytes = SUPABASE_FREE_TIER_BYTES): Pick<StoreStorageUsageReport, 'usagePercent' | 'level' | 'warningAr'> {
  const usagePercent = Math.min(100, Math.round((totalBytes / Math.max(1, quotaBytes)) * 1000) / 10);
  if (usagePercent >= 95) {
    return {
      usagePercent,
      level: 'critical',
      warningAr: 'تحذير حرج: استهلاك التخزين السحابي تجاوز 95%. ننصح بتنزيل نسخة محلية وأرشفة النسخ السحابية القديمة يدوياً (لا يتم حذف أي بيانات تلقائياً).',
    };
  }
  if (usagePercent >= 85) {
    return {
      usagePercent,
      level: 'high',
      warningAr: 'تنبيه: استهلاك التخزين السحابي تجاوز 85%. يُفضّل مراجعة عدد النسخ السحابية المحفوظة.',
    };
  }
  if (usagePercent >= 70) {
    return {
      usagePercent,
      level: 'warning',
      warningAr: 'ملاحظة: استهلاك التخزين تجاوز 70% من الحصة المرجعية (1GB).',
    };
  }
  return { usagePercent, level: 'ok' };
}

export function estimateLocalStoreStorageUsage(state: DatabaseState = db.getRawState()): StoreStorageUsageReport {
  const serialized = JSON.stringify(state);
  const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(serialized).byteLength : serialized.length;
  const rows = Object.values(state).reduce((acc, val) => acc + (Array.isArray(val) ? val.length : 0), 0);
  const quota = evaluateStorageQuotaStatus(bytes);
  return {
    source: 'local_estimate',
    syncRows: rows,
    syncBytes: bytes,
    backupRows: 0,
    backupBytes: 0,
    totalBytes: bytes,
    quotaBytes: SUPABASE_FREE_TIER_BYTES,
    ...quota,
  };
}

export async function fetchCloudStorageUsage(): Promise<StoreStorageUsageReport> {
  if (OPERATIONAL_SYNC_DISABLED) {
    return estimateLocalStoreStorageUsage();
  }
  const prefs = db.getSharedPreferences();
  if (supabase && prefs.cloud_store_id && (typeof navigator === 'undefined' || navigator.onLine)) {
    try {
      const { data, error } = await supabase.rpc('get_store_storage_usage', { p_store_id: prefs.cloud_store_id });
      if (!error && data && typeof data === 'object') {
        const payload = data as Record<string, unknown>;
        const syncBytes = Number(payload.sync_bytes || 0);
        const backupBytes = Number(payload.backup_bytes || 0);
        const totalBytes = Number(payload.total_bytes || syncBytes + backupBytes);
        db.saveSharedPreferences({ last_cloud_storage_bytes: totalBytes });
        return {
          source: 'supabase_rpc',
          syncRows: Number(payload.sync_rows || 0),
          syncBytes,
          backupRows: Number(payload.backup_rows || 0),
          backupBytes,
          totalBytes,
          quotaBytes: SUPABASE_FREE_TIER_BYTES,
          ...evaluateStorageQuotaStatus(totalBytes),
        };
      }
    } catch {
      // Fallback to local estimate if RPC migration is not applied yet.
    }
  }
  return estimateLocalStoreStorageUsage();
}

let activeSync: Promise<SyncResult> | null = null;

export type CloudSnapshotResult = { id: string; createdAt: string; recordCount: number };

export async function createCloudSnapshot(): Promise<CloudSnapshotResult> {
  if (OPERATIONAL_SYNC_DISABLED) {
    throw new Error('تم إيقاف النسخ داخل قاعدة البيانات للحفاظ على الخطة المجانية. استخدم النسخ الاحتياطي عبر Google Drive بالأسفل.');
  }
  if (!supabase) throw new Error('الاتصال السحابي غير مهيأ.');
  const prefs = db.getSharedPreferences();
  if (!prefs.cloud_store_id) throw new Error('سجّل دخول المتجر وسجّل المزامنة السحابية أولاً.');
  await synchronizeStore();
  const raw = db.getRawState();
  const snapshot = {
    ...(JSON.parse(JSON.stringify(raw)) as DatabaseState),
    users: raw.users.map((user) => ({ ...user, password: '', pin_code: '' })),
  };
  const recordCount = [
    'users',
    'products',
    'customers',
    'sales',
    'sale_items',
    'returns',
    'expenses',
    'customer_payments',
    'customer_ledger',
    'customer_credit_transactions',
    'customer_payment_plans',
    'customer_communications',
    'customer_merge_records',
    'drawer_shifts',
  ].reduce(
    (count, key) =>
      count +
      (Array.isArray((raw as unknown as Record<string, unknown>)[key])
        ? ((raw as unknown as Record<string, unknown>)[key] as unknown[]).length
        : 0),
    0,
  );
  const { data, error } = await supabase
    .from('cloud_backups')
    .insert({
      store_id: prefs.cloud_store_id,
      name: `نسخة ${new Date().toLocaleString('ar-YE')}`,
      payload: snapshot,
      record_count: recordCount,
    })
    .select('id,created_at,record_count')
    .single();
  if (error) throw error;
  return { id: String(data.id), createdAt: String(data.created_at), recordCount: Number(data.record_count || recordCount) };
}

export async function restoreCloudSnapshot(): Promise<CloudSnapshotResult> {
  if (OPERATIONAL_SYNC_DISABLED) {
    throw new Error('تم إيقاف الاستعادة من قاعدة البيانات للحفاظ على الخطة المجانية. استخدم الاستعادة عبر Google Drive بالأسفل.');
  }
  if (!supabase) throw new Error('الاتصال السحابي غير مهيأ.');
  const prefs = db.getSharedPreferences();
  if (!prefs.cloud_store_id) throw new Error('سجّل دخول المتجر وسجّل المزامنة السحابية أولاً.');
  const { data, error } = await supabase
    .from('cloud_backups')
    .select('id,created_at,record_count,payload')
    .eq('store_id', prefs.cloud_store_id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('لا توجد نسخة سحابية كاملة محفوظة لهذا المتجر.');
  const restored = data.payload as unknown as DatabaseState;
  if (!restored || !Array.isArray(restored.users) || !Array.isArray(restored.products) || !Array.isArray(restored.sales)) {
    throw new Error('النسخة السحابية غير صالحة أو غير مكتملة؛ لم يتم تغيير البيانات المحلية.');
  }
  const localUsers = db.getRawState().users;
  const users = restored.users.map((user) => {
    const localUser = localUsers.find((candidate) => candidate.id === user.id || candidate.phone === user.phone);
    return localUser ? { ...user, password: localUser.password, pin_code: localUser.pin_code } : user;
  });
  db.restoreFromRawState({ ...restored, users });
  await synchronizeStore({ forceFullSync: true });
  return { id: String(data.id), createdAt: String(data.created_at), recordCount: Number(data.record_count || 0) };
}

let syncPausedForRestore = false;

export function setSyncPausedForRestore(paused: boolean): void {
  syncPausedForRestore = paused;
}

export function isSyncPausedForRestore(): boolean {
  return syncPausedForRestore;
}

export async function synchronizeStore(options?: { forceFullSync?: boolean }): Promise<SyncResult> {
  if (OPERATIONAL_SYNC_DISABLED) {
    return {
      uploaded: 0,
      downloaded: 0,
      queuedRemaining: 0,
      incremental: true,
      completedAt: new Date().toISOString(),
    };
  }
  if (syncPausedForRestore) {
    throw new Error('المزامنة متوقفة مؤقتاً أثناء استعادة النسخة الاحتياطية.');
  }
  if (activeSync) return activeSync;
  activeSync = (async () => {
    if (!supabase) throw new Error('الاتصال السحابي غير مهيأ.');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('الجهاز غير متصل بالإنترنت؛ ستتم المزامنة عند عودة الاتصال.');
    }
    const prefs = db.getSharedPreferences();
    const cloudStoreId = prefs.cloud_store_id;
    const localStoreId = prefs.store_id;
    if (!cloudStoreId || !localStoreId) throw new Error('سجّل الدخول إلى المتجر قبل المزامنة.');

    try {
      const state = JSON.parse(JSON.stringify(db.getRawState())) as DatabaseState;
      const deviceId = prefs.sync_device_id || getUuid();
      const preferenceId = prefs.store_preferences_sync_id || getUuid();
      if (!prefs.sync_device_id || !prefs.store_preferences_sync_id) {
        db.saveSharedPreferences({ sync_device_id: deviceId, store_preferences_sync_id: preferenceId });
      }
      const idsAttached = attachSyncIds(state, localStoreId);
      if (idsAttached) {
        db.restoreFromRawState(state);
      }

      const lastCursor = !options?.forceFullSync ? prefs.last_sync_cursor : undefined;
      const isIncremental = Boolean(lastCursor);
      const downloadedRows: SyncRow[] = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        let query = supabase
          .from('sync_records')
          .select('store_id,entity,record_id,record_data,device_id,updated_at,deleted_at')
          .eq('store_id', cloudStoreId)
          .order('updated_at', { ascending: true })
          .order('record_id', { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (lastCursor) {
          // Strict greater-than cursor avoids re-downloading the boundary row every 60s.
          query = query.gt('updated_at', lastCursor);
        }
        const { data, error } = await query;
        if (error) throw error;
        downloadedRows.push(...((data as SyncRow[]) || []));
        if (!data || data.length < pageSize) break;
      }

      let maxRemoteUpdatedAt = lastCursor || '';
      for (const row of downloadedRows) {
        const ts = syncTime(row.record_data || {}, row.updated_at);
        if (ts > maxRemoteUpdatedAt) maxRemoteUpdatedAt = ts;
      }

      // Only write back to local SQLite when remote changes actually exist.
      if (downloadedRows.length > 0) {
        const mergedState = JSON.parse(JSON.stringify(db.getRawState())) as DatabaseState;
        const remotePreferences = mergeRemote(mergedState, downloadedRows, localStoreId);
        db.restoreFromRawState(mergedState);
        if (remotePreferences && typeof remotePreferences === 'object') {
          const remote = remotePreferences as Record<string, unknown>;
          db.saveSharedPreferences({
            currency_symbol: String(remote.currency_symbol || prefs.currency_symbol || 'ر.ي'),
            receipt_footer: String(remote.receipt_footer || ''),
            receipt_width_mm: remote.receipt_width_mm === '58' ? '58' : '80',
            low_stock_alerts_enabled: remote.low_stock_alerts_enabled !== false,
            store_preferences_updated_at: String(remote._sync_updated_at || ''),
          });
        }
      }

      const rows = buildRows(db.getRawState(), db.getSharedPreferences(), cloudStoreId, localStoreId, deviceId);
      const remoteByKey = new Map(downloadedRows.map((row) => [`${row.entity}:${row.record_id}`, row]));
      const queuedKeys = new Set(loadOfflineSyncQueue().map((item) => item.idempotencyKey));
      const newerLocalRows = rows.filter((row) => {
        const key = `${row.entity}:${row.record_id}`;
        if (queuedKeys.has(key)) return true;
        const remote = remoteByKey.get(key);
        const localTs = syncTime(row.record_data, row.updated_at);
        if (remote) {
          return localTs > syncTime(remote.record_data, remote.updated_at);
        }
        // On incremental sync, only upload rows strictly newer than lastCursor
        // (avoids re-upserting boundary rows every 60s and eliminates wasted UPDATE churn).
        if (isIncremental && lastCursor) {
          return localTs > lastCursor;
        }
        return true;
      });

      const uploadedKeys = new Set<string>();
      let uploaded = 0;
      const orderedUploads = sortRowsByDependencyOrder(newerLocalRows);
      for (const batch of chunk(orderedUploads, 100)) {
        const { error } = await supabase.from('sync_records').upsert(batch, { onConflict: 'store_id,entity,record_id' });
        if (error) {
          // Persist failed/remaining rows in the offline queue for deterministic retry.
          const remaining = orderedUploads.filter((r) => !uploadedKeys.has(`${r.entity}:${r.record_id}`));
          enqueueOfflineMutations(remaining);
          throw error;
        }
        for (const r of batch) {
          uploadedKeys.add(`${r.entity}:${r.record_id}`);
          const ts = syncTime(r.record_data, r.updated_at);
          if (ts > maxRemoteUpdatedAt) maxRemoteUpdatedAt = ts;
        }
        uploaded += batch.length;
      }

      // Clear successfully uploaded keys from the persistent offline queue.
      const remainingQueue = loadOfflineSyncQueue().filter((item) => !uploadedKeys.has(item.idempotencyKey));
      saveOfflineSyncQueue(remainingQueue);

      const completedAt = new Date().toISOString();
      db.saveSharedPreferences({
        last_sync_cursor: maxRemoteUpdatedAt || completedAt,
        last_sync_completed_at: completedAt,
        sync_retry_count: 0,
        sync_next_retry_at: 0,
      });

      await syncCloudStoreNotifications(localStoreId, cloudStoreId).catch(() => undefined);
      return {
        uploaded,
        downloaded: downloadedRows.length,
        queuedRemaining: remainingQueue.length,
        incremental: isIncremental,
        completedAt,
      };
    } catch (err) {
      const latestPrefs = db.getSharedPreferences();
      const nextRetries = (latestPrefs.sync_retry_count || 0) + 1;
      db.saveSharedPreferences({
        sync_retry_count: nextRetries,
        sync_next_retry_at: Date.now() + computeSyncBackoffMs(nextRetries),
      });
      throw err;
    }
  })();
  try {
    return await activeSync;
  } finally {
    activeSync = null;
  }
}

export function startAutoSync(onResult?: (result: SyncResult | null, error?: Error) => void, intervalMs = 60_000) {
  if (OPERATIONAL_SYNC_DISABLED) {
    return () => undefined;
  }
  let running = false;
  const run = async (ignoreBackoff = false) => {
    const prefs = db.getSharedPreferences();
    if (running || syncPausedForRestore || !prefs.cloud_store_id || prefs.sync_auto_enabled === false) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (isWifiOnlyBlocked()) return;
    if (!ignoreBackoff && prefs.sync_next_retry_at && Date.now() < prefs.sync_next_retry_at) return;

    running = true;
    try {
      const result = await synchronizeStore();
      onResult?.(result);
    } catch (error) {
      onResult?.(null, error instanceof Error ? error : new Error(String(error)));
    } finally {
      running = false;
    }
  };

  const onOnline = () => {
    void run(true);
  };
  const onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void run(false);
    }
  };

  if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

  let capListener: Promise<{ remove: () => Promise<void> }> | null = null;
  if (Capacitor.isNativePlatform()) {
    capListener = CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void run(false);
    });
  }

  const timer = typeof window !== 'undefined' ? window.setInterval(() => {
    void run(false);
  }, intervalMs) : null;

  void run(false);

  return () => {
    if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    if (timer !== null && typeof window !== 'undefined') window.clearInterval(timer);
    if (capListener) {
      void capListener.then((handle) => handle.remove()).catch(() => undefined);
    }
  };
}
