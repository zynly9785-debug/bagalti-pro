import { Capacitor } from '@capacitor/core';
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite';
import { clearApplicationRecords, runInExistingTransaction } from './sqliteTransactionUtils.ts';

const DATABASE_NAME = 'bagalati_pro';
const DATABASE_VERSION = 1;

type StoredRow = { entity: string; store_id: number; record_id: string; payload_json: string };
type StateRecord = Record<string, unknown>;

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

/** Native Android persistence backed by encrypted SQLite/SQLCipher. */
export class NativeSqliteStore {
  private connection: SQLiteConnection | null = null;
  private database: SQLiteDBConnection | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private lastError: string | null = null;

  get isOpen(): boolean { return this.database !== null; }
  get error(): string | null { return this.lastError; }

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
    this.database = exists.result
      ? await this.connection.retrieveConnection(DATABASE_NAME, false)
      : await this.connection.createConnection(DATABASE_NAME, true, 'secret', DATABASE_VERSION, false);
    await this.database.open();
    await this.database.execute(`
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
    `);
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

  async replaceState(state: unknown): Promise<void> {
    const db = this.requireDatabase();
    const rows = this.toRows(state);
    await db.beginTransaction();
    try {
      await clearApplicationRecords(db);
      for (const row of rows) await this.upsertRow(db, row);
      await runInExistingTransaction(db, "INSERT INTO app_metadata(key,value) VALUES('state_schema_version','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
      await db.commitTransaction();
    } catch (error) {
      await db.rollbackTransaction().catch(() => undefined);
      throw error;
    }
  }

  saveStateDelta(previous: unknown, next: unknown): void {
    if (previous === next) return;
    this.enqueue(async () => {
      const db = this.requireDatabase();
      const prevObj = (previous || {}) as Record<string, unknown>;
      const nextObj = (next || {}) as Record<string, unknown>;
      const prevEntities = new Set(Object.keys(prevObj));
      const nextEntities = new Set(Object.keys(nextObj));
      const allEntities = new Set([...prevEntities, ...nextEntities]);

      let changed = false;
      const changedBefore = new Map<string, StoredRow>();
      const changedAfter = new Map<string, StoredRow>();

      const allSalesById = new Map<number, number>();
      if (Array.isArray(nextObj.sales)) {
        for (const sale of nextObj.sales as StateRecord[]) allSalesById.set(Number(sale.id), Number(sale.store_id) || 0);
      }
      const prevSalesById = new Map<number, number>();
      if (Array.isArray(prevObj.sales)) {
        for (const sale of prevObj.sales as StateRecord[]) prevSalesById.set(Number(sale.id), Number(sale.store_id) || 0);
      }

      const singleSlice = (entity: string, records: unknown, salesLookup: Map<number, number>): StoredRow[] => {
        if (!Array.isArray(records) || records.length === 0) return [];
        const sliceObj: Record<string, unknown> = { [entity]: records };
        if (entity === 'sale_items') {
          sliceObj.sales = Array.from(salesLookup.entries()).map(([id, store_id]) => ({ id, store_id }));
        }
        return this.toRows(sliceObj).filter((row) => row.entity === entity);
      };

      for (const entity of allEntities) {
        const pList = prevObj[entity];
        const nList = nextObj[entity];
        if (pList === nList) continue;
        changed = true;
        for (const row of singleSlice(entity, pList, prevSalesById)) changedBefore.set(this.rowKey(row), row);
        for (const row of singleSlice(entity, nList, allSalesById)) changedAfter.set(this.rowKey(row), row);
      }
      if (!changed) return;

      await db.beginTransaction();
      try {
        for (const [key, row] of changedAfter) {
          const old = changedBefore.get(key);
          if (!old || old.payload_json !== row.payload_json) await this.upsertRow(db, row);
        }
        for (const [key, row] of changedBefore) {
          if (!changedAfter.has(key)) {
            await runInExistingTransaction(db, 'DELETE FROM app_records WHERE entity = ? AND store_id = ? AND record_id = ?', [row.entity, row.store_id, row.record_id]);
          }
        }
        await runInExistingTransaction(db, "INSERT INTO app_metadata(key,value) VALUES('state_schema_version','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
        await db.commitTransaction();
      } catch (error) {
        await db.rollbackTransaction().catch(() => undefined);
        throw error;
      }
    });
  }

  async loadPreferences<T>(): Promise<T | null> {
    const result = await this.requireDatabase().query('SELECT key, value_json FROM app_preferences');
    if (!result.values?.length) return null;
    const prefs: Record<string, unknown> = {};
    for (const row of result.values as { key: string; value_json: string }[]) prefs[row.key] = JSON.parse(row.value_json);
    return prefs as T;
  }

  savePreferences(prefs: object): void {
    this.enqueue(async () => {
      const db = this.requireDatabase();
      await db.beginTransaction();
      try {
        for (const [key, value] of Object.entries(prefs)) {
          await runInExistingTransaction(db, 'INSERT INTO app_preferences(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json', [key, JSON.stringify(value)]);
        }
        await db.commitTransaction();
      } catch (error) {
        await db.rollbackTransaction().catch(() => undefined);
        throw error;
      }
    });
  }

  async flush(): Promise<void> {
    await this.writeQueue;
    if (this.lastError) {
      const message = this.lastError;
      this.lastError = null;
      throw new Error(message);
    }
  }

  private enqueue(task: () => Promise<void>): void {
    this.writeQueue = this.writeQueue
      .then(task)
      .catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : 'تعذر حفظ البيانات في SQLite';
      });
  }

  private async upsertRow(db: SQLiteDBConnection, row: StoredRow): Promise<void> {
    await runInExistingTransaction(db,
      'INSERT INTO app_records(entity,store_id,record_id,payload_json) VALUES(?,?,?,?) ON CONFLICT(entity,store_id,record_id) DO UPDATE SET payload_json=excluded.payload_json',
      [row.entity, row.store_id, row.record_id, row.payload_json],
    );
  }

  private rowKey(row: StoredRow): string { return `${row.entity}\u0000${row.store_id}\u0000${row.record_id}`; }

  private toRows(value: unknown): StoredRow[] {
    return serializeDatabaseState(value);
  }

  private requireDatabase(): SQLiteDBConnection {
    if (!this.database) throw new Error('قاعدة SQLite غير مهيأة');
    return this.database;
  }
}
