import { Capacitor } from '@capacitor/core';
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite';
import { clearApplicationRecords, runInExistingTransaction } from './sqliteTransactionUtils.ts';

const DATABASE_NAME = 'bagalati_pro';
const DATABASE_VERSION = 1;
export const SYNC_OUTBOX_SEQ_META_KEY = 'sync_outbox_device_seq';
export const STATE_SCHEMA_VERSION_META_KEY = 'state_schema_version';

export const ALL_PERSISTED_ENTITIES = [
  'users',
  'products',
  'customers',
  'sales',
  'sale_items',
  'returns',
  'subscription_packages',
  'parked_sales',
  'expenses',
  'customer_payments',
  'customer_ledger',
  'customer_payment_plans',
  'customer_communications',
  'customer_merge_records',
  'drawer_shifts',
  'quick_products',
  'share_outbox',
  'store_notifications',
  'drawer_close_reports',
  'sync_tombstones',
] as const;

export type PersistedEntity = (typeof ALL_PERSISTED_ENTITIES)[number];
export type OutboxOperation = 'create' | 'update' | 'delete';
export type OutboxStatus = 'pending' | 'sent' | 'failed';

export type StoredRow = { entity: string; store_id: number; record_id: string; payload_json: string };
type StateRecord = Record<string, unknown>;

export interface SyncOutboxDraft {
  event_id: string;
  entity: string;
  store_id: number;
  record_id: string;
  operation: OutboxOperation;
  payload_hash: string;
  payload_json: string | null;
  created_at: string;
}

export interface SyncOutboxEvent extends SyncOutboxDraft {
  device_seq: number;
  status: OutboxStatus;
  attempts: number;
  last_error: string | null;
}

export interface SqliteDatabaseLike {
  query: (statement: string, values?: unknown[]) => Promise<{ values?: unknown[] }>;
  run: (statement: string, values?: unknown[], transaction?: boolean) => Promise<unknown>;
  execute: (statements: string, transaction?: boolean) => Promise<unknown>;
  beginTransaction: () => Promise<unknown>;
  commitTransaction: () => Promise<unknown>;
  rollbackTransaction: () => Promise<unknown>;
}

export interface SaveStateDeltaOptions {
  /** Stable idempotency key for this logical transaction; retries with the same txId never duplicate outbox rows. */
  txId?: string;
  /** Optional ISO timestamp used for outbox created_at (useful for deterministic tests). */
  createdAt?: string;
  /** Optional callback invoked synchronously when the queued SQLite transaction rejects. */
  onError?: (error: Error) => void;
  /** If true (default), refuse to commit a delta built on top of a prior failed transaction until recovered. */
  requireCleanQueue?: boolean;
  /** Optional preference updates to commit atomically inside the SAME SQLite transaction. */
  preferences?: object;
}

export interface ReplaceStateOptions {
  /** Whether to also emit outbox create events for every record in the replaced state (default: false for legacy migration). */
  recordOutbox?: boolean;
  txId?: string;
  createdAt?: string;
}

export const NATIVE_SQLITE_SCHEMA_SQL = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS app_records (
    entity TEXT NOT NULL,
    store_id INTEGER NOT NULL DEFAULT 0,
    record_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    PRIMARY KEY (entity, store_id, record_id)
  );
  CREATE INDEX IF NOT EXISTS app_records_store_entity_idx ON app_records(store_id, entity);
  CREATE TABLE IF NOT EXISTS app_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_preferences (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sync_outbox (
    event_id TEXT PRIMARY KEY NOT NULL,
    device_seq INTEGER NOT NULL UNIQUE,
    entity TEXT NOT NULL,
    store_id INTEGER NOT NULL DEFAULT 0,
    record_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete')),
    payload_hash TEXT NOT NULL,
    payload_json TEXT,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  );
  CREATE INDEX IF NOT EXISTS sync_outbox_status_seq_idx ON sync_outbox(status, device_seq);
  CREATE INDEX IF NOT EXISTS sync_outbox_entity_record_idx ON sync_outbox(entity, store_id, record_id);
`;

/** Fast deterministic synchronous hash (two-lane FNV-1a 64-bit hex) for outbox payload identity. */
export function computeDeterministicPayloadHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** Removes sensitive credential fields before storing a user snapshot inside sync_outbox. */
export function sanitizeOutboxPayloadJson(entity: string, payloadJson: string): string {
  if (entity !== 'users') return payloadJson;
  try {
    const parsed = JSON.parse(payloadJson) as StateRecord;
    const { password: _password, pin_code: _pinCode, ...safe } = parsed;
    return JSON.stringify(safe);
  } catch {
    return payloadJson;
  }
}

export function buildDeterministicEventId(params: {
  txId: string;
  entity: string;
  storeId: number;
  recordId: string;
  operation: OutboxOperation;
  payloadHash: string;
}): string {
  return `evt:${params.txId}:${params.entity}:${params.storeId}:${params.recordId}:${params.operation}:${params.payloadHash}`;
}

function rowKey(row: StoredRow): string {
  return `${row.entity}\u0000${row.store_id}\u0000${row.record_id}`;
}

function singleSliceRows(
  entity: string,
  records: unknown,
  salesLookup: Map<number, number>,
): StoredRow[] {
  if (!Array.isArray(records) || records.length === 0) return [];
  const sliceObj: Record<string, unknown> = { [entity]: records };
  if (entity === 'sale_items') {
    sliceObj.sales = Array.from(salesLookup.entries()).map(([id, store_id]) => ({ id, store_id }));
  }
  return serializeDatabaseState(sliceObj).filter((row) => row.entity === entity);
}

export function computeStateDeltaWithOutbox(
  previous: unknown,
  next: unknown,
  options?: { txId?: string; createdAt?: string },
): {
  upserts: StoredRow[];
  deletes: StoredRow[];
  outboxDrafts: SyncOutboxDraft[];
  txId: string;
} {
  const prevObj = (previous || {}) as Record<string, unknown>;
  const nextObj = (next || {}) as Record<string, unknown>;
  const allEntities = new Set<string>([
    ...ALL_PERSISTED_ENTITIES,
    ...Object.keys(prevObj),
    ...Object.keys(nextObj),
  ]);

  const changedBefore = new Map<string, StoredRow>();
  const changedAfter = new Map<string, StoredRow>();

  const nextSalesById = new Map<number, number>();
  if (Array.isArray(nextObj.sales)) {
    for (const sale of nextObj.sales as StateRecord[]) {
      nextSalesById.set(Number(sale.id), Number(sale.store_id) || 0);
    }
  }
  const prevSalesById = new Map<number, number>();
  if (Array.isArray(prevObj.sales)) {
    for (const sale of prevObj.sales as StateRecord[]) {
      prevSalesById.set(Number(sale.id), Number(sale.store_id) || 0);
    }
  }

  for (const entity of allEntities) {
    const pList = prevObj[entity];
    const nList = nextObj[entity];
    if (pList === nList) continue;
    for (const row of singleSliceRows(entity, pList, prevSalesById)) {
      changedBefore.set(rowKey(row), row);
    }
    for (const row of singleSliceRows(entity, nList, nextSalesById)) {
      changedAfter.set(rowKey(row), row);
    }
  }

  const upserts: StoredRow[] = [];
  const deletes: StoredRow[] = [];
  const outboxDrafts: SyncOutboxDraft[] = [];
  const createdAt = options?.createdAt || new Date().toISOString();

  // Compute deterministic fallback txId from the serialized delta itself so identical retries never duplicate.
  const signatureParts: string[] = [];

  for (const [key, row] of changedAfter) {
    const old = changedBefore.get(key);
    if (!old) {
      upserts.push(row);
      const safePayload = sanitizeOutboxPayloadJson(row.entity, row.payload_json);
      const payloadHash = computeDeterministicPayloadHash(safePayload);
      signatureParts.push(`C:${row.entity}:${row.store_id}:${row.record_id}:${payloadHash}`);
      outboxDrafts.push({
        event_id: '',
        entity: row.entity,
        store_id: row.store_id,
        record_id: row.record_id,
        operation: 'create',
        payload_hash: payloadHash,
        payload_json: safePayload,
        created_at: createdAt,
      });
    } else if (old.payload_json !== row.payload_json) {
      upserts.push(row);
      const safePayload = sanitizeOutboxPayloadJson(row.entity, row.payload_json);
      const payloadHash = computeDeterministicPayloadHash(safePayload);
      signatureParts.push(`U:${row.entity}:${row.store_id}:${row.record_id}:${payloadHash}`);
      outboxDrafts.push({
        event_id: '',
        entity: row.entity,
        store_id: row.store_id,
        record_id: row.record_id,
        operation: 'update',
        payload_hash: payloadHash,
        payload_json: safePayload,
        created_at: createdAt,
      });
    }
  }

  for (const [key, row] of changedBefore) {
    if (!changedAfter.has(key)) {
      deletes.push(row);
      const safeOldPayload = sanitizeOutboxPayloadJson(row.entity, row.payload_json);
      const payloadHash = computeDeterministicPayloadHash(`DELETE:${safeOldPayload}`);
      signatureParts.push(`D:${row.entity}:${row.store_id}:${row.record_id}:${payloadHash}`);
      outboxDrafts.push({
        event_id: '',
        entity: row.entity,
        store_id: row.store_id,
        record_id: row.record_id,
        operation: 'delete',
        payload_hash: payloadHash,
        payload_json: null,
        created_at: createdAt,
      });
    }
  }

  const txId = options?.txId || `tx_${computeDeterministicPayloadHash(signatureParts.sort().join('|'))}`;
  for (const draft of outboxDrafts) {
    draft.event_id = buildDeterministicEventId({
      txId,
      entity: draft.entity,
      storeId: draft.store_id,
      recordId: draft.record_id,
      operation: draft.operation,
      payloadHash: draft.payload_hash,
    });
  }

  return { upserts, deletes, outboxDrafts, txId };
}

export function serializeDatabaseState(value: unknown): StoredRow[] {
  const state = (value || {}) as Record<string, unknown>;
  const rows: StoredRow[] = [];
  const append = (entity: string, records: unknown, getId: (record: StateRecord) => unknown, getStore: (record: StateRecord) => unknown) => {
    if (!Array.isArray(records)) return;
    for (const value of records) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`سجل SQLite غير صالح في ${entity}`);
      const record = value as StateRecord;
      const id = getId(record);
      if ((typeof id !== 'string' && typeof id !== 'number') || String(id).trim() === '') throw new Error(`معرّف SQLite غير صالح في ${entity}`);
      const storeId = Number(getStore(record)) || 0;
      rows.push({ entity, store_id: storeId, record_id: String(id), payload_json: JSON.stringify(record) });
    }
  };

  const salesById = new Map<number, number>();
  if (Array.isArray(state.sales)) {
    for (const sale of state.sales as StateRecord[]) salesById.set(Number(sale.id), Number(sale.store_id) || 0);
  }
  append('users', state.users, (record) => record.id, (record) => record.id);
  append('products', state.products, (record) => record.id, (record) => record.store_id);
  append('customers', state.customers, (record) => record.id, (record) => record.store_id);
  append('sales', state.sales, (record) => record.id, (record) => record.store_id);
  append('sale_items', state.sale_items, (record) => record.id, (record) => salesById.get(Number(record.sale_id)) || 0);
  append('returns', state.returns, (record) => record.id, (record) => record.store_id);
  append('expenses', state.expenses, (record) => record.id, (record) => record.store_id);
  append('subscription_packages', state.subscription_packages, (record) => record.id, () => 0);
  append('parked_sales', state.parked_sales, (record) => record.id, (record) => record.store_id);
  append('quick_products', state.quick_products, (record) => record.product_id, (record) => record.store_id);
  append('customer_payments', state.customer_payments, (record) => record.id, (record) => record.store_id);
  append('customer_ledger', state.customer_ledger, (record) => record.id, (record) => record.store_id);
  append('customer_payment_plans', state.customer_payment_plans, (record) => record.id, (record) => record.store_id);
  append('customer_communications', state.customer_communications, (record) => record.id, (record) => record.store_id);
  append('customer_merge_records', state.customer_merge_records, (record) => record.id, (record) => record.store_id);
  append('drawer_shifts', state.drawer_shifts, (record) => record.id, (record) => record.store_id);
  append('share_outbox', state.share_outbox, (record) => record.id, (record) => record.store_id);
  append('store_notifications', state.store_notifications, (record) => record.id, (record) => record.store_id);
  append('drawer_close_reports', state.drawer_close_reports, (record) => record.id, (record) => record.store_id);
  append('sync_tombstones', state.sync_tombstones, (record) => `${record.entity}:${record.sync_id}`, (record) => record.store_id);
  return rows;
}

/** Native Android persistence backed by encrypted SQLite/SQLCipher with atomic sync_outbox. */
export class NativeSqliteStore {
  private connection: SQLiteConnection | null = null;
  private database: SqliteDatabaseLike | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private lastError: string | null = null;
  private poisonError: Error | null = null;
  private pendingErrors: string[] = [];
  private pendingWriteCount = 0;

  get isOpen(): boolean { return this.database !== null; }
  get error(): string | null { return this.poisonError?.message ?? this.lastError; }
  get pendingWrites(): number { return this.pendingWriteCount; }
  get isPoisoned(): boolean { return this.poisonError !== null; }

  /** Attach an existing SQLite connection (used for deterministic transactional tests in Node). */
  async openWithDatabase(database: SqliteDatabaseLike): Promise<void> {
    this.database = database;
    this.lastError = null;
    await this.runSchemaMigration(database);
  }

  async open(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;

    const storedSecret = await CapacitorSQLite.isSecretStored();
    if (!storedSecret.result) {
      const bytes = new Uint8Array(32);
      globalThis.crypto.getRandomValues(bytes);
      const passphrase = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
      await CapacitorSQLite.setEncryptionSecret({ passphrase });
    }

    this.connection = new SQLiteConnection(CapacitorSQLite);
    await this.connection.checkConnectionsConsistency();
    const exists = await this.connection.isConnection(DATABASE_NAME, false);
    const nativeDb: SQLiteDBConnection = exists.result
      ? await this.connection.retrieveConnection(DATABASE_NAME, false)
      : await this.connection.createConnection(DATABASE_NAME, true, 'secret', DATABASE_VERSION, false);
    await nativeDb.open();
    this.database = nativeDb;
    await this.runSchemaMigration(nativeDb);
  }

  /** Non-destructive additive schema migration: never drops or wipes existing app_records. */
  private async runSchemaMigration(db: SqliteDatabaseLike): Promise<void> {
    await db.execute(NATIVE_SQLITE_SCHEMA_SQL);
    // Ensure device_seq metadata is seeded to at least MAX(device_seq) without ever resetting it downwards.
    const meta = await db.query('SELECT value FROM app_metadata WHERE key = ? LIMIT 1', [SYNC_OUTBOX_SEQ_META_KEY]);
    if (!meta.values?.length) {
      const maxRow = await db.query('SELECT COALESCE(MAX(device_seq), 0) AS max_seq FROM sync_outbox');
      const rawMax = (maxRow.values?.[0] as { max_seq?: unknown } | undefined)?.max_seq;
      const seededSeq = Number.isFinite(Number(rawMax)) && Number(rawMax) >= 0 ? Math.floor(Number(rawMax)) : 0;
      await db.run(
        'INSERT INTO app_metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING',
        [SYNC_OUTBOX_SEQ_META_KEY, String(seededSeq)],
      );
    }
  }

  async loadState<T>(): Promise<T | null> {
    const db = this.requireDatabase();
    const marker = await db.query("SELECT value FROM app_metadata WHERE key = 'state_schema_version' LIMIT 1");
    if (!marker.values?.length) return null;

    const result = await db.query('SELECT entity, store_id, record_id, payload_json FROM app_records ORDER BY entity, store_id, record_id');
    const state: Record<string, unknown[]> = {};
    for (const row of (result.values || []) as StoredRow[]) {
      if (!state[row.entity]) state[row.entity] = [];
      state[row.entity].push(JSON.parse(row.payload_json));
    }
    return state as T;
  }

  async replaceState(state: unknown, options?: ReplaceStateOptions): Promise<void> {
    const rows = this.toRows(state);
    return this.enqueue(async () => {
      const db = this.requireDatabase();
      await db.beginTransaction();
      try {
        await clearApplicationRecords(db);
        for (const row of rows) await this.upsertRow(db, row);
        if (options?.recordOutbox && rows.length > 0) {
          const createdAt = options.createdAt || new Date().toISOString();
          const txId = options.txId || `replace_${computeDeterministicPayloadHash(rows.map((r) => `${r.entity}:${r.store_id}:${r.record_id}:${r.payload_json}`).join('|'))}`;
          const drafts: SyncOutboxDraft[] = rows.map((row) => {
            const safePayload = sanitizeOutboxPayloadJson(row.entity, row.payload_json);
            const payloadHash = computeDeterministicPayloadHash(safePayload);
            return {
              event_id: buildDeterministicEventId({
                txId,
                entity: row.entity,
                storeId: row.store_id,
                recordId: row.record_id,
                operation: 'create',
                payloadHash,
              }),
              entity: row.entity,
              store_id: row.store_id,
              record_id: row.record_id,
              operation: 'create',
              payload_hash: payloadHash,
              payload_json: safePayload,
              created_at: createdAt,
            };
          });
          await this.appendOutboxEventsInTransaction(db, drafts);
        }
        await runInExistingTransaction(
          db,
          'INSERT INTO app_metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
          [STATE_SCHEMA_VERSION_META_KEY, '1'],
        );
        await db.commitTransaction();
      } catch (error) {
        await db.rollbackTransaction().catch(() => undefined);
        throw error;
      }
    });
  }

  /**
   * Computes row diff & outbox events synchronously BEFORE enqueuing so subsequent
   * in-memory mutations can never corrupt the committed delta. Returns a Promise
   * that resolves ONLY after SQLite commits both app_records and sync_outbox, and
   * rejects on any persistence error (never swallowing errors).
   */
  saveStateDelta(previous: unknown, next: unknown, options?: SaveStateDeltaOptions): Promise<void> {
    if (previous === next) return Promise.resolve();
    let delta: ReturnType<typeof computeStateDeltaWithOutbox>;
    try {
      delta = computeStateDeltaWithOutbox(previous, next, {
        txId: options?.txId,
        createdAt: options?.createdAt,
      });
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error('تعذر تجهيز تغييرات SQLite');
      this.lastError = normalized.message;
      options?.onError?.(normalized);
      return Promise.reject(normalized);
    }

    let prefOps: Array<{ key: string; serialized: string | null }> = [];
    if (options?.preferences) {
      try {
        prefOps = Object.entries(options.preferences).map(([key, value]) => ({
          key,
          serialized: value === undefined ? null : JSON.stringify(value),
        }));
      } catch (error) {
        const normalized = error instanceof Error ? error : new Error('تعذر تسلسل تفضيلات التطبيق');
        this.lastError = normalized.message;
        options?.onError?.(normalized);
        return Promise.reject(normalized);
      }
    }

    if (delta.upserts.length === 0 && delta.deletes.length === 0 && delta.outboxDrafts.length === 0 && prefOps.length === 0) {
      return Promise.resolve();
    }

    return this.enqueue(async () => {
      if (options?.requireCleanQueue !== false && this.poisonError) {
        throw new Error(`تم إلغاء الكتابة لحماية سلامة البيانات بعد فشل معاملة سابقة: ${this.poisonError.message}`);
      }
      const db = this.requireDatabase();
      await db.beginTransaction();
      try {
        for (const row of delta.upserts) {
          await this.upsertRow(db, row);
        }
        for (const row of delta.deletes) {
          await runInExistingTransaction(
            db,
            'DELETE FROM app_records WHERE entity = ? AND store_id = ? AND record_id = ?',
            [row.entity, row.store_id, row.record_id],
          );
        }
        await this.appendOutboxEventsInTransaction(db, delta.outboxDrafts);
        await this.applyPreferenceOpsInTransaction(db, prefOps);
        await runInExistingTransaction(
          db,
          'INSERT INTO app_metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
          [STATE_SCHEMA_VERSION_META_KEY, '1'],
        );
        await db.commitTransaction();
      } catch (error) {
        await db.rollbackTransaction().catch(() => undefined);
        const normalized = error instanceof Error ? error : new Error('تعذر حفظ البيانات في SQLite');
        if (!this.poisonError) this.poisonError = normalized;
        throw normalized;
      }
    }, options?.onError);
  }

  async loadPreferences<T>(): Promise<T | null> {
    const result = await this.requireDatabase().query('SELECT key, value_json FROM app_preferences');
    if (!result.values?.length) return null;
    const prefs: Record<string, unknown> = {};
    for (const row of result.values as { key: string; value_json: string }[]) prefs[row.key] = JSON.parse(row.value_json);
    return prefs as T;
  }

  savePreferences(prefs: object, onError?: (error: Error) => void): Promise<void> {
    let prefOps: Array<{ key: string; serialized: string | null }>;
    try {
      prefOps = Object.entries(prefs).map(([key, value]) => ({
        key,
        serialized: value === undefined ? null : JSON.stringify(value),
      }));
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error('تعذر تسلسل تفضيلات التطبيق');
      this.lastError = normalized.message;
      onError?.(normalized);
      return Promise.reject(normalized);
    }

    return this.enqueue(async () => {
      if (this.poisonError) {
        throw new Error(`تم إلغاء حفظ التفضيلات لحماية سلامة البيانات بعد فشل معاملة سابقة: ${this.poisonError.message}`);
      }
      const db = this.requireDatabase();
      await db.beginTransaction();
      try {
        await this.applyPreferenceOpsInTransaction(db, prefOps);
        await db.commitTransaction();
      } catch (error) {
        await db.rollbackTransaction().catch(() => undefined);
        const normalized = error instanceof Error ? error : new Error('تعذر حفظ تفضيلات التطبيق في SQLite');
        if (!this.poisonError) this.poisonError = normalized;
        throw normalized;
      }
    }, onError);
  }

  async getSyncOutboxEvents(status?: OutboxStatus): Promise<SyncOutboxEvent[]> {
    const db = this.requireDatabase();
    const result = status
      ? await db.query(
          'SELECT event_id, device_seq, entity, store_id, record_id, operation, payload_hash, payload_json, created_at, status, attempts, last_error FROM sync_outbox WHERE status = ? ORDER BY device_seq ASC',
          [status],
        )
      : await db.query(
          'SELECT event_id, device_seq, entity, store_id, record_id, operation, payload_hash, payload_json, created_at, status, attempts, last_error FROM sync_outbox ORDER BY device_seq ASC',
        );
    return ((result.values || []) as SyncOutboxEvent[]).map((row) => ({
      ...row,
      device_seq: Number(row.device_seq),
      store_id: Number(row.store_id),
      attempts: Number(row.attempts || 0),
    }));
  }

  async getCurrentDeviceSeq(): Promise<number> {
    const db = this.requireDatabase();
    const result = await db.query('SELECT value FROM app_metadata WHERE key = ? LIMIT 1', [SYNC_OUTBOX_SEQ_META_KEY]);
    const raw = (result.values?.[0] as { value?: unknown } | undefined)?.value;
    const seq = Number(raw);
    return Number.isFinite(seq) && seq >= 0 ? Math.floor(seq) : 0;
  }

  async markOutboxEventStatus(eventId: string, status: OutboxStatus, lastError?: string | null): Promise<void> {
    return this.enqueue(async () => {
      const db = this.requireDatabase();
      await db.beginTransaction();
      try {
        await runInExistingTransaction(
          db,
          'UPDATE sync_outbox SET status = ?, attempts = attempts + CASE WHEN ? = \'failed\' THEN 1 ELSE 0 END, last_error = ? WHERE event_id = ?',
          [status, status, lastError ?? null, eventId],
        );
        await db.commitTransaction();
      } catch (error) {
        await db.rollbackTransaction().catch(() => undefined);
        throw error;
      }
    });
  }

  async flush(): Promise<void> {
    // Drain loop: ensure every write queued before OR during the wait completes before resolving.
    let guard = 0;
    while (this.pendingWriteCount > 0 || guard === 0) {
      guard += 1;
      await this.writeQueue;
      if (guard > 1000) {
        throw new Error('تعذر إنهاء طابور حفظ SQLite بسبب استمرار كتابات متتالية.');
      }
    }
    if (this.poisonError || this.pendingErrors.length > 0 || this.lastError) {
      const firstError = this.poisonError?.message || this.pendingErrors[0] || this.lastError || 'تعذر حفظ البيانات في SQLite';
      this.pendingErrors = [];
      this.lastError = null;
      this.poisonError = null;
      throw new Error(firstError);
    }
  }

  clearError(): void {
    this.lastError = null;
    this.poisonError = null;
    this.pendingErrors = [];
  }

  private async appendOutboxEventsInTransaction(db: SqliteDatabaseLike, drafts: SyncOutboxDraft[]): Promise<void> {
    if (drafts.length === 0) return;

    const seqRes = await db.query('SELECT value FROM app_metadata WHERE key = ? LIMIT 1', [SYNC_OUTBOX_SEQ_META_KEY]);
    const rawSeq = (seqRes.values?.[0] as { value?: unknown } | undefined)?.value;
    let nextSeq = Number.isFinite(Number(rawSeq)) && Number(rawSeq) >= 0 ? Math.floor(Number(rawSeq)) : 0;

    // Fallback check in case app_metadata was missing or stale relative to existing outbox rows.
    const maxRes = await db.query('SELECT COALESCE(MAX(device_seq), 0) AS max_seq FROM sync_outbox');
    const maxSeq = Number((maxRes.values?.[0] as { max_seq?: unknown } | undefined)?.max_seq || 0);
    if (Number.isFinite(maxSeq) && maxSeq > nextSeq) {
      nextSeq = Math.floor(maxSeq);
    }

    let insertedAny = false;
    for (const draft of drafts) {
      // Idempotency check inside the same transaction prevents duplicate event_id and sequence gaps.
      const existing = await db.query('SELECT 1 AS found FROM sync_outbox WHERE event_id = ? LIMIT 1', [draft.event_id]);
      if (existing.values && existing.values.length > 0) {
        continue;
      }
      nextSeq += 1;
      await runInExistingTransaction(
        db,
        `INSERT OR IGNORE INTO sync_outbox(
          event_id, device_seq, entity, store_id, record_id, operation, payload_hash, payload_json, created_at, status, attempts, last_error
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          draft.event_id,
          nextSeq,
          draft.entity,
          draft.store_id,
          draft.record_id,
          draft.operation,
          draft.payload_hash,
          draft.payload_json,
          draft.created_at,
          'pending',
          0,
          null,
        ],
      );
      insertedAny = true;
    }

    if (insertedAny) {
      await runInExistingTransaction(
        db,
        'INSERT INTO app_metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        [SYNC_OUTBOX_SEQ_META_KEY, String(nextSeq)],
      );
    }
  }

  private enqueue(task: () => Promise<void>, onError?: (error: Error) => void): Promise<void> {
    this.pendingWriteCount += 1;
    const run = this.writeQueue.then(task);
    this.writeQueue = run.then(
      () => {
        this.pendingWriteCount = Math.max(0, this.pendingWriteCount - 1);
      },
      (error: unknown) => {
        this.pendingWriteCount = Math.max(0, this.pendingWriteCount - 1);
        const normalized = error instanceof Error ? error : new Error('تعذر حفظ البيانات في SQLite');
        this.lastError = normalized.message;
        this.pendingErrors.push(normalized.message);
        onError?.(normalized);
      },
    );
    return run;
  }

  private async applyPreferenceOpsInTransaction(
    db: SqliteDatabaseLike,
    prefOps: Array<{ key: string; serialized: string | null }>,
  ): Promise<void> {
    for (const op of prefOps) {
      if (op.serialized === null) {
        await runInExistingTransaction(db, 'DELETE FROM app_preferences WHERE key = ?', [op.key]);
      } else {
        await runInExistingTransaction(
          db,
          'INSERT INTO app_preferences(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json',
          [op.key, op.serialized],
        );
      }
    }
  }

  private async upsertRow(db: SqliteDatabaseLike, row: StoredRow): Promise<void> {
    await runInExistingTransaction(
      db,
      'INSERT INTO app_records(entity,store_id,record_id,payload_json) VALUES(?,?,?,?) ON CONFLICT(entity,store_id,record_id) DO UPDATE SET payload_json=excluded.payload_json',
      [row.entity, row.store_id, row.record_id, row.payload_json],
    );
  }

  private toRows(value: unknown): StoredRow[] {
    return serializeDatabaseState(value);
  }

  private requireDatabase(): SqliteDatabaseLike {
    if (!this.database) throw new Error('قاعدة SQLite غير مهيأة');
    return this.database;
  }
}
