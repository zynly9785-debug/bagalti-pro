/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Capacitor } from '@capacitor/core';
import { User, Product, Customer, CustomerPayment, CustomerLedgerEntry, CustomerPaymentPlan, CustomerCommunication, CustomerMergeRecord, CustomerCreditTransaction, DrawerShift, DrawerCloseReportSnapshot, StoreNotification, Sale, SaleItem, ReturnItem, SubscriptionPackage, SharedPreferences, ParkedSale, Expense, ShareOutboxItem, PaymentMethod, PaymentSplit, ReturnRefundMethod, ReturnProductCondition } from '../types/index.ts';
import { calculateZReportBreakdown, formatCurrency } from '../utils/pureLogic.ts';
import { calculateUnifiedDrawerSummary, calculateUnifiedProfitReport, isBankTransferMethod, isNetworkPaymentMethod, resolveReturnSettlementBreakdown, resolveSalePaymentBreakdown, type UnifiedProfitReport } from '../utils/accountingEngine.ts';
import { isStoreRestricted, validateFullNameParts } from '../utils/appRules.ts';
import { NativeSqliteStore, type OutboxStatus, type SyncOutboxEvent } from './NativeSqliteStore.ts';

const roundMoney = (v: number): number => Math.round((Number(v) || 0) * 100) / 100;

const STORAGE_KEY = 'grocery_pos_sqlite_db_clean_prod_v1';
const PREFS_KEY = 'grocery_pos_shared_prefs_clean_prod_v1';

/** Convert a entered package count to the canonical quantity stored in base units. */
export const convertSaleUnitsToBaseUnits = (quantity: number, factor: number): number => {
  if (!Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(factor) || factor <= 0) {
    throw new Error('كمية أو معامل تحويل غير صالح');
  }
  return quantity * factor;
};

export interface DatabaseState {
  users: User[];
  products: Product[];
  customers: Customer[];
  sales: Sale[];
  sale_items: SaleItem[];
  returns: ReturnItem[];
  subscription_packages: SubscriptionPackage[];
  parked_sales?: ParkedSale[];
  expenses?: Expense[];
  customer_payments?: CustomerPayment[];
  customer_ledger?: CustomerLedgerEntry[];
  customer_payment_plans?: CustomerPaymentPlan[];
  customer_communications?: CustomerCommunication[];
  customer_merge_records?: CustomerMergeRecord[];
  customer_credit_transactions?: CustomerCreditTransaction[];
  drawer_shifts?: DrawerShift[];
  quick_products?: { store_id: number; product_id: number; sync_id?: string }[];
  share_outbox?: ShareOutboxItem[];
  store_notifications?: StoreNotification[];
  drawer_close_reports?: DrawerCloseReportSnapshot[];
  sync_tombstones?: { store_id: number; entity: 'customer' | 'expense' | 'quick_product'; sync_id: string; deleted_at: string }[];
}

// الباقات والأسعار ينشئها مالك التطبيق؛ لا توجد بيانات افتراضية تجريبية.
const INITIAL_PACKAGES: SubscriptionPackage[] = [];

// قاعدة بيانات إنتاجية نظيفة تماماً بدون أي بيانات تجريبية وهمية
const INITIAL_USERS: User[] = [];
const INITIAL_PRODUCTS: Product[] = [];
const INITIAL_CUSTOMERS: Customer[] = [];
const INITIAL_SALES: Sale[] = [];
const INITIAL_SALE_ITEMS: SaleItem[] = [];
const INITIAL_RETURNS: ReturnItem[] = [];

export interface SQLiteDatabaseHelperOptions {
  nativeStore?: NativeSqliteStore;
  isNativeOverride?: boolean;
}

export class SQLiteDatabaseHelper {
  private state: DatabaseState;
  private lastCommittedSnapshot?: DatabaseState;
  private lastDurableState: DatabaseState;
  private lastDurableSnapshot?: DatabaseState;
  private lastDurablePrefs: SharedPreferences;
  private readonly nativeStore: NativeSqliteStore;
  private readonly isNativeOverride?: boolean;
  private sharedPreferences: SharedPreferences;
  private inMemoryTxSeq = 0;
  private confirmedTxSeq = 0;
  private prefTxSeq = 0;
  private lastPersistError: string | null = null;
  private lastWritePromise: Promise<void> = Promise.resolve();
  private criticalWriteChain: Promise<void> = Promise.resolve();
  private restorePaused = false;
  private readonly mutationListeners = new Set<
    (previousState: DatabaseState | undefined, nextState: DatabaseState) => void
  >();

  constructor(options?: SQLiteDatabaseHelperOptions) {
    this.nativeStore = options?.nativeStore ?? new NativeSqliteStore();
    this.isNativeOverride = options?.isNativeOverride;
    this.state = this.loadState();
    this.lastCommittedSnapshot = this.cloneState(this.state);
    this.lastDurableState = this.state;
    this.lastDurableSnapshot = this.lastCommittedSnapshot;
    this.sharedPreferences = this.loadSharedPreferencesFromLegacyStorage();
    this.lastDurablePrefs = this.sharedPreferences;
  }

  private isNativeMode(): boolean {
    return this.isNativeOverride !== undefined ? this.isNativeOverride : Capacitor.isNativePlatform();
  }

  private emitWriteError(error: Error, scope: 'state' | 'preferences'): void {
    this.lastPersistError = error.message;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(
          new CustomEvent('bagalati:sqlite-write-error', {
            detail: { scope, message: error.message },
          }),
        );
      } catch {
        // Never hide original error due to listener issues.
      }
    }
  }

  private shallowEqualIgnoringSyncTimestamp(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
    if (a === b) return true;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    let countA = 0;
    for (let i = 0; i < keysA.length; i += 1) {
      const k = keysA[i];
      if (k === '_sync_updated_at') continue;
      countA += 1;
      const va = a[k];
      const vb = b[k];
      if (va === vb) continue;
      if (va !== null && vb !== null && typeof va === 'object' && typeof vb === 'object') {
        if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
      } else {
        return false;
      }
    }
    let countB = 0;
    for (let i = 0; i < keysB.length; i += 1) {
      if (keysB[i] !== '_sync_updated_at') countB += 1;
    }
    return countA === countB;
  }

  private cloneRow(row: unknown): unknown {
    if (!row || typeof row !== 'object') return row;
    if (Array.isArray(row)) return row.map((item) => this.cloneRow(item));
    return { ...(row as Record<string, unknown>) };
  }

  private cloneState(state: DatabaseState, previousState?: DatabaseState, previousSnapshot?: DatabaseState): DatabaseState {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(state) as (keyof DatabaseState)[];
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const val = state[key];
      if (!Array.isArray(val)) {
        out[key] = val;
        continue;
      }
      // Reuse already-cloned immutable snapshot array when the collection reference did not change.
      if (previousState && previousSnapshot && val === previousState[key] && Array.isArray(previousSnapshot[key])) {
        out[key] = previousSnapshot[key];
        continue;
      }
      const prevArr = previousSnapshot && Array.isArray(previousSnapshot[key]) ? (previousSnapshot[key] as unknown[]) : undefined;
      const cloned = new Array(val.length);
      for (let j = 0; j < val.length; j += 1) {
        const item = val[j];
        if (prevArr && j < prevArr.length && item === (previousState?.[key] as unknown[] | undefined)?.[j]) {
          cloned[j] = prevArr[j];
        } else {
          cloned[j] = this.cloneRow(item);
        }
      }
      out[key] = cloned;
    }
    return out as unknown as DatabaseState;
  }

  public subscribeMutations(
    listener: (previousState: DatabaseState | undefined, nextState: DatabaseState) => void,
  ): () => void {
    this.mutationListeners.add(listener);
    return () => {
      this.mutationListeners.delete(listener);
    };
  }

  /** Initialize encrypted native SQLite, migrating the previous local snapshot once without wiping existing records. */
  public async initialize(): Promise<void> {
    if (!this.isNativeMode()) return;
    if (!this.nativeStore.isOpen) {
      await this.nativeStore.open();
    }
    const persistedState = await this.nativeStore.loadState<DatabaseState>();
    if (persistedState) {
      this.state = this.normalizeState(persistedState);
      if (persistedState.users?.some((user) => Boolean(user.password))) {
        await this.nativeStore.replaceState(this.state, { recordOutbox: false });
      }
    } else {
      const legacy = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
      if (legacy) {
        try { this.state = this.normalizeState(JSON.parse(legacy)); } catch { /* Keep safe empty state. */ }
      }
      await this.nativeStore.replaceState(this.state, { recordOutbox: false });
    }
    const persistedPreferences = await this.nativeStore.loadPreferences<SharedPreferences>();
    if (persistedPreferences) {
      this.sharedPreferences = { ...this.defaultPreferences(), ...persistedPreferences };
    } else {
      await this.nativeStore.savePreferences(this.sharedPreferences);
    }
    await this.nativeStore.flush();
    if (this.nativeStore.error) throw new Error(this.nativeStore.error);
    this.lastPersistError = null;
    this.lastCommittedSnapshot = this.cloneState(this.state);
    this.lastDurableState = this.state;
    this.lastDurableSnapshot = this.lastCommittedSnapshot;
    this.lastDurablePrefs = this.sharedPreferences;
    this.confirmedTxSeq = this.inMemoryTxSeq;
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(PREFS_KEY);
    }
  }

  /** Wait until ALL pending native SQLite writes finish; rejects if any write failed (never swallows errors). */
  /** Re-reads fresh state from native SQLite or localStorage and notifies all UI listeners */
  public async reloadFromStorage(): Promise<void> {
    await this.flushPendingWrites();
    if (this.isNativeMode() && this.nativeStore.isOpen) {
      const persistedState = await this.nativeStore.loadState<DatabaseState>();
      if (persistedState) {
        const previous = this.lastCommittedSnapshot;
        this.state = this.normalizeState(persistedState);
        this.lastCommittedSnapshot = this.cloneState(this.state);
        this.lastDurableState = this.state;
        this.lastDurableSnapshot = this.lastCommittedSnapshot;
        this.mutationListeners.forEach((listener) => {
          try { listener(previous, this.lastCommittedSnapshot!); } catch { /* ignore */ }
        });
      }
      const persistedPreferences = await this.nativeStore.loadPreferences<SharedPreferences>();
      if (persistedPreferences) {
        this.sharedPreferences = { ...this.defaultPreferences(), ...persistedPreferences };
        this.lastDurablePrefs = this.sharedPreferences;
      }
    } else {
      const previous = this.lastCommittedSnapshot;
      this.state = this.loadState();
      this.lastCommittedSnapshot = this.cloneState(this.state);
      this.lastDurableState = this.state;
      this.lastDurableSnapshot = this.lastCommittedSnapshot;
      this.sharedPreferences = this.loadSharedPreferencesFromLegacyStorage();
      this.lastDurablePrefs = this.sharedPreferences;
      this.mutationListeners.forEach((listener) => {
        try { listener(previous, this.lastCommittedSnapshot!); } catch { /* ignore */ }
      });
    }
  }

  public async flushPendingWrites(): Promise<void> {
    let guard = 0;
    while (true) {
      guard += 1;
      const currentPromise = this.lastWritePromise;
      await currentPromise.catch(() => undefined);
      if (this.isNativeMode() && this.nativeStore.isOpen) {
        try {
          await this.nativeStore.flush();
        } catch (err) {
          this.lastPersistError = null;
          throw err;
        }
      }
      const stillPending = this.isNativeMode() && this.nativeStore.isOpen && this.nativeStore.pendingWrites > 0;
      if (!stillPending && this.lastWritePromise === currentPromise) break;
      if (guard > 1000) {
        throw new Error('تعذر إنهاء طابور حفظ البيانات بسبب تتابع مستمر للكتابات.');
      }
    }
    if (this.lastPersistError) {
      const message = this.lastPersistError;
      this.lastPersistError = null;
      throw new Error(message);
    }
  }

  /**
   * Serializes a critical business operation (sale, return, payment, expense, stock edit, shift close)
   * so concurrent calls never interleave, waits for actual SQLite + sync_outbox commit before resolving,
   * and rolls memory cleanly back to the last durable committed snapshot on any failure.
   */
  public async runCriticalWrite<T>(fn: () => T | Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.criticalWriteChain;
    this.criticalWriteChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      // Ensure any prior queued writes are durably committed before starting this operation.
      await this.flushPendingWrites();
      const beforeState = this.lastDurableState;
      const beforeSnapshot = this.lastDurableSnapshot;
      const beforePrefs = this.lastDurablePrefs;
      try {
        const result = await fn();
        await this.flushPendingWrites();
        return result;
      } catch (err) {
        this.state = beforeState;
        this.lastCommittedSnapshot = beforeSnapshot;
        this.sharedPreferences = beforePrefs;
        this.nativeStore.clearError();
        this.lastPersistError = null;
        this.confirmedTxSeq = this.inMemoryTxSeq;
        throw err instanceof Error ? err : new Error('تعذر تأكيد حفظ العملية في قاعدة البيانات.');
      }
    } finally {
      release();
    }
  }

  /** Returns durability status so sync/backup flows can verify SQLite commit before claiming success. */
  public getWriteDurabilityStatus(): {
    pendingCount: number;
    inMemoryTxSeq: number;
    confirmedTxSeq: number;
    lastError: string | null;
    isDurable: boolean;
  } {
    const pendingCount = this.isNativeMode() && this.nativeStore.isOpen ? this.nativeStore.pendingWrites : 0;
    const error = this.lastPersistError || this.nativeStore.error;
    return {
      pendingCount,
      inMemoryTxSeq: this.inMemoryTxSeq,
      confirmedTxSeq: this.confirmedTxSeq,
      lastError: error,
      isDurable: pendingCount === 0 && !error && this.confirmedTxSeq >= this.inMemoryTxSeq,
    };
  }

  public async getSyncOutboxEvents(status?: OutboxStatus): Promise<SyncOutboxEvent[]> {
    if (!this.nativeStore.isOpen) return [];
    return this.nativeStore.getSyncOutboxEvents(status);
  }

  public async getCurrentDeviceSeq(): Promise<number> {
    if (!this.nativeStore.isOpen) return 0;
    return this.nativeStore.getCurrentDeviceSeq();
  }

  public async markOutboxEventStatus(eventId: string, status: OutboxStatus, lastError?: string | null): Promise<void> {
    if (!this.nativeStore.isOpen) return;
    await this.nativeStore.markOutboxEventStatus(eventId, status, lastError);
  }

  private defaultPreferences(): SharedPreferences {
    return { user_id: null, store_id: null, status: 'active', is_suspended_flag: false, biometric_enabled: false };
  }

  private normalizeState(value: Partial<DatabaseState>): DatabaseState {
    const parsed = value || {};
    return {
      // Supabase is the credential authority; never retain merchant passwords in app state.
      users: (parsed.users || []).map((user) => ({ ...user, password: '' })),
      products: (parsed.products || []).map((product) => ({
        ...product,
        base_units_per_sale_unit: Number.isFinite(product.base_units_per_sale_unit) && (product.base_units_per_sale_unit || 0) > 0
          ? product.base_units_per_sale_unit : 1,
      })),
      customers: parsed.customers || [],
      sales: parsed.sales || [],
      sale_items: parsed.sale_items || [],
      returns: parsed.returns || [],
      subscription_packages: parsed.subscription_packages || [],
      parked_sales: parsed.parked_sales || [],
      expenses: parsed.expenses || [],
      customer_payments: parsed.customer_payments || [],
      customer_ledger: parsed.customer_ledger || [],
      customer_credit_transactions: parsed.customer_credit_transactions || [],
      customer_payment_plans: parsed.customer_payment_plans || [],
      customer_communications: parsed.customer_communications || [],
      customer_merge_records: parsed.customer_merge_records || [],
      drawer_shifts: parsed.drawer_shifts || [],
      quick_products: parsed.quick_products || [],
      share_outbox: parsed.share_outbox || [],
      store_notifications: parsed.store_notifications || [],
      drawer_close_reports: parsed.drawer_close_reports || [],
      sync_tombstones: parsed.sync_tombstones || [],
    };
  }

  private loadState(): DatabaseState {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!parsed.subscription_packages) {
          parsed.subscription_packages = INITIAL_PACKAGES;
        }
        // Old records have no package factor; keep their historical quantities unchanged.
        parsed.products = (parsed.products || []).map((product: Product) => ({
          ...product,
          base_units_per_sale_unit: Number.isFinite(product.base_units_per_sale_unit) && product.base_units_per_sale_unit! > 0
            ? product.base_units_per_sale_unit : 1,
        }));
        const normalized = this.normalizeState(parsed);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        return normalized;
      }
    } catch {
      // fallback
    }
    const defaultState: DatabaseState = {
      users: INITIAL_USERS,
      products: INITIAL_PRODUCTS,
      customers: INITIAL_CUSTOMERS,
      sales: INITIAL_SALES,
      sale_items: INITIAL_SALE_ITEMS,
      returns: INITIAL_RETURNS,
      subscription_packages: INITIAL_PACKAGES,
      parked_sales: [],
      expenses: [],
      customer_payments: [],
      customer_ledger: [],
      customer_credit_transactions: [],
      customer_payment_plans: [],
      customer_communications: [],
      customer_merge_records: [],
      drawer_shifts: [],
      quick_products: [],
      share_outbox: [],
      store_notifications: [],
      drawer_close_reports: [],
    };
    this.persist(defaultState);
    return defaultState;
  }

  private persist(state: DatabaseState, options?: { preferences?: Partial<SharedPreferences>; allowDuringRestore?: boolean }) {
    if (this.restorePaused && !options?.allowDuringRestore) {
      throw new Error('الكتابة متوقفة مؤقتاً أثناء استعادة النسخة الاحتياطية لحماية البيانات.');
    }
    const previous = this.lastCommittedSnapshot ?? (this.state as DatabaseState | undefined);
    const previousStateRef = this.state;
    const syncCollections = ['products', 'customers', 'sales', 'sale_items', 'returns', 'expenses', 'customer_payments', 'customer_ledger', 'customer_credit_transactions', 'customer_payment_plans', 'customer_communications', 'customer_merge_records', 'drawer_shifts', 'quick_products'] as const;
    const timestamp = new Date().toISOString();
    const nowMs = Date.now();
    for (const collection of syncCollections) {
      const nextRows = (state[collection] || []) as Array<Record<string, unknown>>;
      const oldRows = ((previous?.[collection] as unknown[]) || []) as Array<Record<string, unknown>>;
      // Fast path: untouched collection reference needs zero diffing or timestamp updates.
      if (previous && nextRows === (previousStateRef?.[collection] as unknown)) {
        continue;
      }
      const rowDiffKey = (r: Record<string, unknown>): string => {
        if (collection === 'quick_products') {
          return `${String(r.store_id ?? '')}:${String(r.product_id ?? '')}`;
        }
        return String(r.sync_id || r.id || '');
      };
      const oldById = new Map<string, Record<string, unknown>>();
      for (let i = 0; i < oldRows.length; i += 1) {
        oldById.set(rowDiffKey(oldRows[i]), oldRows[i]);
      }
      for (let i = 0; i < nextRows.length; i += 1) {
        const row = nextRows[i];
        const key = rowDiffKey(row);
        const oldRow = oldById.get(key);
        if (!oldRow) {
          row._sync_updated_at = row._sync_updated_at || timestamp;
          continue;
        }
        if (row === oldRow) {
          row._sync_updated_at = oldRow._sync_updated_at || row._sync_updated_at;
          continue;
        }
        if (!this.shallowEqualIgnoringSyncTimestamp(row, oldRow)) {
          const oldTime = Date.parse(String(oldRow._sync_updated_at || '')) || 0;
          row._sync_updated_at = new Date(Math.max(nowMs, oldTime + 1)).toISOString();
        } else {
          row._sync_updated_at = oldRow._sync_updated_at || row._sync_updated_at;
        }
      }
    }
    const nextTxSeq = this.inMemoryTxSeq + 1;
    this.inMemoryTxSeq = nextTxSeq;
    const txId = `m${nextTxSeq}_${nowMs.toString(36)}`;
    const nextSnapshot = this.cloneState(state, previousStateRef, previous);
    const updatedPrefs = options?.preferences ? { ...this.sharedPreferences, ...options.preferences } : undefined;

    if (this.isNativeMode() && this.nativeStore.isOpen) {
      this.state = state;
      this.lastCommittedSnapshot = nextSnapshot;
      if (updatedPrefs) this.sharedPreferences = updatedPrefs;
      const writePromise = this.nativeStore.saveStateDelta(previous, nextSnapshot, {
        txId,
        createdAt: timestamp,
        requireCleanQueue: true,
        preferences: options?.preferences,
        onError: (err) => {
          // Always restore memory back to the last durably committed snapshot so
          // a failed transaction never leaves uncommitted/divergent data in memory.
          this.state = this.lastDurableState;
          this.lastCommittedSnapshot = this.lastDurableSnapshot;
          if (updatedPrefs) this.sharedPreferences = this.lastDurablePrefs;
          this.emitWriteError(err, 'state');
        },
      });
      this.lastWritePromise = writePromise.then(
        () => {
          this.lastDurableState = state;
          this.lastDurableSnapshot = nextSnapshot;
          if (updatedPrefs) this.lastDurablePrefs = updatedPrefs;
          if (nextTxSeq > this.confirmedTxSeq) this.confirmedTxSeq = nextTxSeq;
        },
        () => {
          // Error is already surfaced via onError callback, lastPersistError, and nativeStore.flush().
        },
      );
    } else {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
          if (updatedPrefs) {
            localStorage.setItem(PREFS_KEY, JSON.stringify(updatedPrefs));
          }
        } catch (err) {
          const normalized = err instanceof Error ? err : new Error('تعذر حفظ البيانات محلياً (localStorage)');
          this.state = this.lastDurableState;
          this.lastCommittedSnapshot = this.lastDurableSnapshot;
          if (updatedPrefs) this.sharedPreferences = this.lastDurablePrefs;
          this.emitWriteError(normalized, 'state');
          throw normalized;
        }
      }
      this.state = state;
      this.lastCommittedSnapshot = nextSnapshot;
      this.lastDurableState = state;
      this.lastDurableSnapshot = nextSnapshot;
      if (updatedPrefs) {
        this.sharedPreferences = updatedPrefs;
        this.lastDurablePrefs = updatedPrefs;
      }
      this.confirmedTxSeq = nextTxSeq;
      this.lastPersistError = null;
    }

    if (this.mutationListeners.size > 0) {
      this.mutationListeners.forEach((listener) => {
        try {
          listener(previous, nextSnapshot);
        } catch {
          // Never allow listener errors to block database persistence
        }
      });
    }
  }

  private tombstone(state: DatabaseState, storeId: number, entity: 'customer' | 'expense' | 'quick_product', syncId?: string) {
    if (!syncId) return;
    const tombstones = state.sync_tombstones || [];
    const deletedAt = new Date().toISOString();
    state.sync_tombstones = [
      ...tombstones.filter((row) => !(row.store_id === storeId && row.entity === entity && row.sync_id === syncId)),
      { store_id: storeId, entity, sync_id: syncId, deleted_at: deletedAt },
    ];
  }

  public resetToDefaults() {
    const defaultState: DatabaseState = {
      users: JSON.parse(JSON.stringify(INITIAL_USERS)),
      products: JSON.parse(JSON.stringify(INITIAL_PRODUCTS)),
      customers: JSON.parse(JSON.stringify(INITIAL_CUSTOMERS)),
      sales: JSON.parse(JSON.stringify(INITIAL_SALES)),
      sale_items: JSON.parse(JSON.stringify(INITIAL_SALE_ITEMS)),
      returns: [],
      subscription_packages: [],
      parked_sales: [],
      expenses: [],
      customer_payments: [],
      customer_ledger: [],
      customer_credit_transactions: [],
      customer_payment_plans: [],
      customer_communications: [],
      customer_merge_records: [],
      drawer_shifts: [],
      quick_products: [],
      share_outbox: [],
      store_notifications: [],
      drawer_close_reports: [],
      sync_tombstones: [],
    };
    this.persist(defaultState);
    return defaultState;
  }

  public getRawState(): DatabaseState {
    return this.state;
  }

  public setWritesPausedForRestore(paused: boolean): void {
    this.restorePaused = paused;
  }

  public isWritesPausedForRestore(): boolean {
    return this.restorePaused;
  }

  public restoreFromRawState(newState: DatabaseState) {
    const normalizedCustomers = (newState.customers || []).map((c) => ({
      ...c,
      credit_balance: Number.isFinite(Number(c.credit_balance)) && Number(c.credit_balance) > 0 ? Number(c.credit_balance) : 0,
    }));
    newState = {
      ...newState,
      customers: normalizedCustomers,
      customer_credit_transactions: Array.isArray(newState.customer_credit_transactions) ? newState.customer_credit_transactions : [],
    };
    this.persist(newState);
  }

  /**
   * Atomically replaces database state inside a single SQLite transaction (BEGIN/COMMIT/ROLLBACK).
   * Rolls memory back cleanly to the last durable committed snapshot on any failure.
   */
  public async replaceStateAtomic(newState: DatabaseState): Promise<void> {
    await this.flushPendingWrites();
    const beforeState = this.lastDurableState;
    const beforeSnapshot = this.lastDurableSnapshot;
    const normalized = this.normalizeState(newState);
    const nextSnapshot = this.cloneState(normalized);

    if (this.isNativeMode() && this.nativeStore.isOpen) {
      try {
        await this.nativeStore.replaceState(nextSnapshot, { recordOutbox: false });
        await this.nativeStore.flush();
        this.state = normalized;
        this.lastCommittedSnapshot = nextSnapshot;
        this.lastDurableState = normalized;
        this.lastDurableSnapshot = nextSnapshot;
        this.lastPersistError = null;
        this.confirmedTxSeq = this.inMemoryTxSeq;
      } catch (err) {
        this.state = beforeState;
        this.lastCommittedSnapshot = beforeSnapshot;
        this.nativeStore.clearError();
        this.lastPersistError = null;
        this.confirmedTxSeq = this.inMemoryTxSeq;
        throw err instanceof Error ? err : new Error('تعذر استبدال بيانات قاعدة SQLite؛ تمت إعادة الحالة السابقة.');
      }
    } else {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        } catch (err) {
          this.state = beforeState;
          this.lastCommittedSnapshot = beforeSnapshot;
          throw err instanceof Error ? err : new Error('تعذر حفظ البيانات المستعادة محلياً.');
        }
      }
      this.state = normalized;
      this.lastCommittedSnapshot = nextSnapshot;
      this.lastDurableState = normalized;
      this.lastDurableSnapshot = nextSnapshot;
      this.lastPersistError = null;
      this.confirmedTxSeq = this.inMemoryTxSeq;
    }

    if (this.mutationListeners.size > 0) {
      this.mutationListeners.forEach((listener) => {
        try {
          listener(beforeSnapshot, nextSnapshot);
        } catch {
          // Never allow listener errors to break restore.
        }
      });
    }
  }

  // --- SharedPreferences helper ---
  public getSharedPreferences(): SharedPreferences {
    return this.sharedPreferences;
  }

  private loadSharedPreferencesFromLegacyStorage(): SharedPreferences {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (raw) return { ...this.defaultPreferences(), ...JSON.parse(raw) };
    } catch {
      // ignore
    }
    return this.defaultPreferences();
  }

  public saveSharedPreferences(prefs: Partial<SharedPreferences>) {
    const before = this.sharedPreferences;
    const updated = { ...before, ...prefs };
    const preferenceKeys: (keyof SharedPreferences)[] = ['currency_symbol', 'receipt_footer', 'receipt_width_mm', 'low_stock_alerts_enabled'];
    const preferencesChanged = preferenceKeys.some((key) => Object.prototype.hasOwnProperty.call(prefs, key) && before[key] !== updated[key]);
    if (preferencesChanged) updated.store_preferences_updated_at = new Date().toISOString();
    const nextPrefSeq = this.prefTxSeq + 1;
    this.prefTxSeq = nextPrefSeq;
    if (this.isNativeMode() && this.nativeStore.isOpen) {
      this.sharedPreferences = updated;
      const writePromise = this.nativeStore.savePreferences(updated, (err) => {
        this.sharedPreferences = this.lastDurablePrefs;
        this.emitWriteError(err, 'preferences');
      });
      this.lastWritePromise = writePromise.then(
        () => {
          this.lastDurablePrefs = updated;
        },
        () => undefined,
      );
    } else {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(PREFS_KEY, JSON.stringify(updated));
        } catch (err) {
          const normalized = err instanceof Error ? err : new Error('تعذر حفظ إعدادات التطبيق محلياً');
          this.sharedPreferences = this.lastDurablePrefs;
          this.emitWriteError(normalized, 'preferences');
          throw normalized;
        }
      }
      this.sharedPreferences = updated;
      this.lastDurablePrefs = updated;
    }
    return updated;
  }

  // --- Users Table operations ---
  public findUserById(id: number): User | null {
    return this.state.users.find((u) => u.id === id) || null;
  }

  public findUserByPhone(phone: string): User | null {
    const trimmedPhone = phone.trim();
    return this.state.users.find((u) => u.phone === trimmedPhone) || null;
  }

  public isPhoneRegistered(phone: string): boolean {
    const trimmed = phone.trim();
    return this.state.users.some((u) => u.phone === trimmed);
  }

  public registerUser(
    userData: Omit<User, 'id' | 'subscription_end' | 'role' | 'status' | 'suspension_reason'>,
    options?: { skipNamePartsCheck?: boolean; subscription_start?: number; created_at?: string },
  ): User {
    const ownerName = (userData.owner_name || '').trim();
    if (!options?.skipNamePartsCheck) {
      const check = validateFullNameParts(ownerName);
      if (!check.isValid) {
        throw new Error(check.error);
      }
    }
    const now = Date.now();
    const createdAtIso = options?.created_at ?? new Date(now).toISOString();
    const newId = this.state.users.length ? Math.max(...this.state.users.map((u) => u.id)) + 1 : 1;
    const subscription_end = now + 60 * 24 * 60 * 60 * 1000; // 60 days
    const newUser: User = {
      ...userData,
      owner_name: ownerName,
      id: newId,
      subscription_start: options?.subscription_start ?? now,
      subscription_end,
      created_at: createdAtIso,
      role: 'merchant',
      status: 'active',
      suspension_reason: null,
      last_login_at: userData.last_login_at ?? createdAtIso,
      login_count: userData.login_count ?? 1,
    };
    const updatedUsers = [...this.state.users, newUser];
    this.persist({ ...this.state, users: updatedUsers });
    return newUser;
  }

  public recordUserLogin(userId: number, timestampIso = new Date().toISOString()): User | null {
    let recorded: User | null = null;
    const updatedUsers = this.state.users.map((u) => {
      if (u.id !== userId) return u;
      recorded = {
        ...u,
        last_login_at: timestampIso,
        login_count: Math.max(0, Number(u.login_count) || 0) + 1,
      };
      return recorded;
    });
    if (recorded) {
      this.persist({ ...this.state, users: updatedUsers });
    }
    return recorded;
  }

  public updateUserProfile(userId: number, updates: Partial<User>) {
    const exists = this.state.users.some((u) => u.id === userId);
    if (exists) {
      const updatedUsers = this.state.users.map((u) => {
        if (u.id !== userId) return u;
        const mergedLoginCount = Math.max(
          Number(u.login_count) || 0,
          Number(updates.login_count) || 0,
        );
        return {
          ...u,
          ...updates,
          id: u.id,
          // Never erase an established subscription_start with undefined.
          subscription_start: updates.subscription_start ?? u.subscription_start,
          created_at: updates.created_at ?? u.created_at,
          last_login_at: updates.last_login_at ?? u.last_login_at,
          login_count: mergedLoginCount > 0 ? mergedLoginCount : undefined,
        };
      });
      this.persist({ ...this.state, users: updatedUsers });
      return;
    }
    const now = Date.now();
    const created: User = {
      id: userId,
      store_name: (updates.store_name || 'متجري').trim(),
      owner_name: (updates.owner_name || 'صاحب المتجر').trim(),
      phone: (updates.phone || this.sharedPreferences.last_phone || '').trim(),
      password: '',
      governorate: (updates.governorate || '').trim(),
      district: (updates.district || '').trim(),
      neighborhood: (updates.neighborhood || '').trim(),
      pin_code: (updates.pin_code || this.sharedPreferences.current_pin || '1234').trim(),
      subscription_start: updates.subscription_start ?? now,
      subscription_end: updates.subscription_end ?? now + 60 * 24 * 60 * 60 * 1000,
      created_at: updates.created_at ?? new Date(now).toISOString(),
      role: updates.role || 'merchant',
      status: updates.status || 'active',
      suspension_reason: updates.suspension_reason ?? null,
      subscription_price: updates.subscription_price,
      last_login_at: updates.last_login_at ?? null,
      login_count: updates.login_count ?? 0,
    };
    this.persist({ ...this.state, users: [...this.state.users, created] });
  }

  public getStoreRestriction(storeId: number, now = Date.now()) {
    const serverFloor = Number(this.getSharedPreferences().last_known_server_time_ms || 0);
    const effectiveNow = Number.isFinite(serverFloor) && serverFloor > now ? serverFloor : now;
    return isStoreRestricted(this.findUserById(storeId), effectiveNow);
  }

  private assertStoreWritable(storeId: number) {
    const restriction = this.getStoreRestriction(storeId);
    if (restriction.restricted) {
      throw new Error(restriction.message || 'حساب المتجر مقيد حالياً؛ القراءة والنسخ الاحتياطي فقط متاحان.');
    }
  }

  public deleteLocalAccountAndLogout(storeId: number): void {
    const salesToKeep = this.state.sales.filter((s) => s.store_id !== storeId);
    const keptSaleIds = new Set(salesToKeep.map((s) => s.id));
    this.persist({
      ...this.state,
      users: this.state.users.filter((u) => u.id !== storeId),
      products: this.state.products.filter((p) => p.store_id !== storeId),
      customers: this.state.customers.filter((c) => c.store_id !== storeId),
      sales: salesToKeep,
      sale_items: this.state.sale_items.filter((si) => keptSaleIds.has(si.sale_id)),
      returns: this.state.returns.filter((r) => r.store_id !== storeId),
      parked_sales: (this.state.parked_sales || []).filter((p) => p.store_id !== storeId),
      expenses: (this.state.expenses || []).filter((e) => e.store_id !== storeId),
      customer_payments: (this.state.customer_payments || []).filter((p) => p.store_id !== storeId),
      customer_ledger: (this.state.customer_ledger || []).filter((l) => l.store_id !== storeId),
      customer_credit_transactions: (this.state.customer_credit_transactions || []).filter((tx) => tx.store_id !== storeId),
      customer_payment_plans: (this.state.customer_payment_plans || []).filter((p) => p.store_id !== storeId),
      customer_communications: (this.state.customer_communications || []).filter((c) => c.store_id !== storeId),
      customer_merge_records: (this.state.customer_merge_records || []).filter((m) => m.store_id !== storeId),
      drawer_shifts: (this.state.drawer_shifts || []).filter((s) => s.store_id !== storeId),
      quick_products: (this.state.quick_products || []).filter((q) => q.store_id !== storeId),
      share_outbox: (this.state.share_outbox || []).filter((o) => o.store_id !== storeId),
      store_notifications: (this.state.store_notifications || []).filter((n) => n.store_id !== storeId),
      drawer_close_reports: (this.state.drawer_close_reports || []).filter((r) => r.store_id !== storeId),
    });
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(`bagalti_quick_${storeId}`);
      }
    } catch {
      // ignore
    }
    this.saveSharedPreferences({
      user_id: null,
      store_id: null,
      cloud_user_id: undefined,
      cloud_store_id: undefined,
      status: 'active',
      is_suspended_flag: false,
      biometric_enabled: false,
      last_phone: undefined,
      username: undefined,
      offline_password_hash: undefined,
      active_shift_id: undefined,
      current_pin: undefined,
    });
  }

  // --- Products Table operations (Enforcing WHERE store_id = ?) ---
  public getProducts(store_id: number, includeInactive = false): Product[] {
    return this.state.products.filter(
      (p) => p.store_id === store_id && (includeInactive ? true : p.is_active === 1)
    );
  }

  public getProductByBarcode(store_id: number, barcode: string): Product | null {
    const trimmed = barcode.trim();
    return (
      this.state.products.find(
        (p) => p.store_id === store_id && p.barcode === trimmed && p.is_active === 1
      ) || null
    );
  }

  public searchProducts(store_id: number, query: string): Product[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.getProducts(store_id);
    return this.state.products.filter(
      (p) =>
        p.store_id === store_id &&
        p.is_active === 1 &&
        (p.name.toLowerCase().includes(q) || p.barcode.includes(q))
    );
  }

  public insertProduct(data: Omit<Product, 'id'>): Product {
    this.assertStoreWritable(data.store_id);
    const newId = this.state.products.length ? Math.max(...this.state.products.map((p) => p.id)) + 1 : 1;
    const factor = Number.isFinite(data.base_units_per_sale_unit) && (data.base_units_per_sale_unit || 0) > 0
      ? data.base_units_per_sale_unit! : 1;
    const newProd: Product = { ...data, base_units_per_sale_unit: factor, id: newId };
    const updated = [...this.state.products, newProd];
    this.persist({ ...this.state, products: updated });
    return newProd;
  }

  public updateProduct(store_id: number, productId: number, updates: Partial<Product>) {
    this.assertStoreWritable(store_id);
    const updated = this.state.products.map((p) => {
      if (p.id === productId && p.store_id === store_id) {
        return { ...p, ...updates };
      }
      return p;
    });
    this.persist({ ...this.state, products: updated });
  }

  public softDeleteProduct(store_id: number, productId: number) {
    this.assertStoreWritable(store_id);
    this.updateProduct(store_id, productId, { is_active: 0 });
  }

  public getQuickProducts(store_id: number): Product[] {
    let rawIds: number[];
    if (Capacitor.isNativePlatform() && this.nativeStore.isOpen) {
      rawIds = (this.state.quick_products || []).filter((entry) => entry.store_id === store_id).map((entry) => entry.product_id);
    } else {
      try {
        const parsed = JSON.parse(localStorage.getItem(`bagalti_quick_${store_id}`) || '[]');
        rawIds = Array.isArray(parsed) ? parsed : [];
      } catch {
        rawIds = [];
      }
    }
    const ids = Array.from(new Set(rawIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)));
    return ids.map((id) => this.state.products.find((product) => product.id === id && product.store_id === store_id && product.is_active === 1)).filter((product): product is Product => !!product);
  }
  public toggleQuickProduct(store_id: number, productId: number) {
    if (!Number.isInteger(productId) || productId <= 0) {
      return this.getQuickProducts(store_id);
    }
    let rawIds: number[];
    if (Capacitor.isNativePlatform() && this.nativeStore.isOpen) {
      rawIds = (this.state.quick_products || []).filter((entry) => entry.store_id === store_id).map((entry) => entry.product_id);
    } else {
      try {
        const parsed = JSON.parse(localStorage.getItem(`bagalti_quick_${store_id}`) || '[]');
        rawIds = Array.isArray(parsed) ? parsed : [];
      } catch {
        rawIds = [];
      }
    }
    const ids = Array.from(new Set(rawIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)));
    const removing = ids.includes(productId);
    const next = removing ? ids.filter((id) => id !== productId) : [...ids, productId];
    const storeQuickEntries = (this.state.quick_products || []).filter((entry) => entry.store_id === store_id);
    const otherStores = (this.state.quick_products || []).filter((entry) => entry.store_id !== store_id);
    const matchingOldEntries = storeQuickEntries.filter((entry) => entry.product_id === productId);
    const newState = {
      ...this.state,
      quick_products: [
        ...otherStores,
        ...next.map((id) => {
          const existing = storeQuickEntries.find((entry) => entry.product_id === id);
          const syncId = existing?.sync_id || (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : undefined);
          return { store_id, product_id: id, ...(syncId ? { sync_id: syncId } : {}) };
        }),
      ],
    };
    if (removing) {
      for (const oldEntry of matchingOldEntries) {
        this.tombstone(newState, store_id, 'quick_product', oldEntry.sync_id);
      }
    }
    this.persist(newState);
    if (!(Capacitor.isNativePlatform() && this.nativeStore.isOpen)) localStorage.setItem(`bagalti_quick_${store_id}`, JSON.stringify(next));
    return this.getQuickProducts(store_id);
  }

  // --- Customers Table operations (Enforcing WHERE store_id = ?) ---
  public getCustomers(store_id: number): Customer[] {
    return this.state.customers.filter((c) => c.store_id === store_id);
  }

  public getCustomerById(store_id: number, customerId: number): Customer | null {
    return this.state.customers.find((c) => c.store_id === store_id && c.id === customerId) || null;
  }

  public searchCustomers(store_id: number, query: string): Customer[] {
    const q = query.trim().toLowerCase();
    if (!q) return this.getCustomers(store_id);
    return this.state.customers.filter(
      (c) =>
        c.store_id === store_id &&
        (c.name.toLowerCase().includes(q) || c.phone.includes(q))
    );
  }

  public insertCustomer(store_id: number, name: string, phone: string, initialDebt = 0, details: Partial<Customer> = {}): Customer {
    const cleanName = name.trim();
    const cleanPhone = phone.trim();
    if (!cleanName) throw new Error('اسم العميل مطلوب');
    if (cleanPhone && this.state.customers.some((c) => c.store_id === store_id && c.phone.trim() === cleanPhone)) {
      throw new Error('يوجد عميل مسجل بنفس رقم الهاتف');
    }
    if (cleanName && this.state.customers.some((c) => c.store_id === store_id && c.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      throw new Error('يوجد عميل مسجل بهذا الاسم');
    }
    const opening = Number.isFinite(initialDebt) ? Math.max(0, initialDebt) : 0;
    const limit = Number.isFinite(details.credit_limit) ? Math.max(0, Number(details.credit_limit)) : 50000;
    const newId = this.state.customers.length ? Math.max(...this.state.customers.map((c) => c.id)) + 1 : 1;
    const now = new Date().toISOString();
    const newCust: Customer = {
      id: newId, store_id, name: cleanName, phone: cleanPhone, total_debt: opening,
      credit_limit: limit,
      phone_secondary: details.phone_secondary?.trim() || '',
      address: details.address?.trim() || '',
      image_url: details.image_url || '',
      notes: details.notes?.trim() || '',
      category: details.category || 'جديد',
      status: details.category === 'موقوف' ? 'suspended' : (details.status || 'active'),
      credit_warning_percent: details.credit_warning_percent || 80,
      allow_credit_override: details.allow_credit_override || false,
      payment_term_days: details.payment_term_days || 30,
      opening_balance: opening,
      opening_balance_date: details.opening_balance_date || now.slice(0, 10),
      next_due_at: details.next_due_at || undefined,
      registered_at: now,
    };
    const ledger = [...(this.state.customer_ledger || [])];
    if (opening > 0) {
      ledger.unshift({
        id: ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1,
        store_id, customer_id: newId, date: newCust.opening_balance_date || now,
        reference: `OPEN-${newId}`, description: 'رصيد افتتاحي', debit: opening, credit: 0,
        kind: 'opening_balance', source_id: newId,
      });
    }
    this.persist({ ...this.state, customers: [...this.state.customers, newCust], customer_ledger: ledger });
    return newCust;
  }

  public updateCustomerDebt(store_id: number, customerId: number, deltaDebt: number) {
    const updated = this.state.customers.map((c) => {
      if (c.id === customerId && c.store_id === store_id) {
        const nextDebt = Math.max(0, c.total_debt + deltaDebt);
        return { ...c, total_debt: nextDebt };
      }
      return c;
    });
    this.persist({ ...this.state, customers: updated });
  }

  public getCustomerCreditBalance(store_id: number, customerId: number): number {
    const c = this.getCustomerById(store_id, customerId);
    return roundMoney(Math.max(0, c?.credit_balance || 0));
  }

  public getCustomerCreditTransactions(store_id: number, customerId?: number): CustomerCreditTransaction[] {
    return (this.state.customer_credit_transactions || []).filter(
      (tx) => tx.store_id === store_id && (!customerId || tx.customer_id === customerId),
    );
  }

  private buildNextCreditTx(
    list: CustomerCreditTransaction[],
    tx: Omit<CustomerCreditTransaction, 'id' | 'sequence' | 'sync_id'>,
  ): CustomerCreditTransaction | null {
    if (list.some((existing) => existing.store_id === tx.store_id && existing.idempotency_key === tx.idempotency_key)) {
      return null;
    }
    const id = list.length ? Math.max(...list.map((e) => e.id)) + 1 : 1;
    const sequence = list.reduce((max, e) => Math.max(max, e.sequence || 0), 0) + 1;
    return {
      ...tx,
      id,
      sequence,
      sync_id: `cct_${tx.store_id}_${id}_${tx.idempotency_key.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)}`,
    };
  }

  public payCustomerDebt(store_id: number, customerId: number, amount: number, options: {method?: CustomerPayment['method']; reference?: string; saleIds?: number[]; notes?: string; date?: string; idempotencyKey?: string} = {}): CustomerPayment {
    const customer = this.getCustomerById(store_id, customerId);
    if (!customer) throw new Error('العميل غير موجود');
    const paid = roundMoney(Number(amount));
    if (!Number.isFinite(paid) || paid <= 0) throw new Error('مبلغ السداد غير صالح');
    const payments = this.state.customer_payments || [];
    const nextSeqId = payments.length ? Math.max(...payments.map((p) => p.id)) + 1 : 1;
    const receiptNumber = options.idempotencyKey || `RCPT-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${store_id}-${customerId}-${nextSeqId}`;
    const existingPayment = options.idempotencyKey
      ? payments.find((p) => p.store_id === store_id && (p.receipt_number === receiptNumber || p.idempotency_key === options.idempotencyKey))
      : undefined;
    if (existingPayment) {
      return existingPayment;
    }
    const currentDebt = roundMoney(Math.max(0, customer.total_debt || 0));
    const currentCredit = roundMoney(Math.max(0, customer.credit_balance || 0));
    const debtApplied = roundMoney(Math.min(currentDebt, paid));
    const creditAdded = roundMoney(Math.max(0, paid - debtApplied));
    const nextDebt = roundMoney(Math.max(0, currentDebt - debtApplied));
    const nextCredit = roundMoney(currentCredit + creditAdded);

    const id = payments.length ? Math.max(...payments.map((p) => p.id)) + 1 : 1;
    const date = options.date || new Date().toISOString();
    const activeShift = this.getActiveDrawerShift(store_id);
    const payment: CustomerPayment = {
      id, store_id, customer_id: customerId, amount: paid,
      method: options.method || 'نقداً', reference: options.reference?.trim() || '',
      sale_ids: options.saleIds || [], notes: options.notes?.trim() || '', created_at: date, receipt_number: receiptNumber,
      idempotency_key: options.idempotencyKey || receiptNumber,
      debt_applied_amount: debtApplied,
      credit_added_amount: creditAdded,
      credit_balance_before: currentCredit,
      credit_balance_after: nextCredit,
      operator_name: activeShift?.operator_name,
      shift_id: activeShift?.id,
    };
    let remainingToAllocate = debtApplied;
    const saleIds = new Set(options.saleIds || []);
    const updatedSales = this.state.sales.map((sale) => {
      if (sale.store_id !== store_id || sale.customer_id !== customerId || sale.remaining_amount <= 0) return sale;
      if (saleIds.size && !saleIds.has(sale.id)) return sale;
      const allocation = roundMoney(Math.min(remainingToAllocate, sale.remaining_amount));
      remainingToAllocate = roundMoney(remainingToAllocate - allocation);
      return allocation > 0
        ? { ...sale, remaining_amount: roundMoney(Math.max(0, sale.remaining_amount - allocation)), paid_amount: roundMoney(sale.paid_amount + allocation) }
        : sale;
    });
    const updatedCustomers = this.state.customers.map((c) => c.id === customerId && c.store_id === store_id
      ? { ...c, total_debt: nextDebt, credit_balance: nextCredit, last_payment_at: date, next_due_at: c.next_due_at }
      : c);
    const ledger = [...(this.state.customer_ledger || [])];
    const nextLedgerId = () => ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1;
    if (debtApplied > 0) {
      ledger.unshift({
        id: nextLedgerId(),
        store_id, customer_id: customerId, date, reference: receiptNumber,
        description: `سند قبض - ${options.method || 'نقداً'}`, debit: 0, credit: debtApplied,
        kind: 'payment', source_id: payment.id,
      });
    }
    const creditTxs = [...(this.state.customer_credit_transactions || [])];
    if (creditAdded > 0) {
      const tx = this.buildNextCreditTx(creditTxs, {
        store_id,
        customer_id: customerId,
        kind: 'overpayment_credit',
        amount: creditAdded,
        created_at: date,
        payment_id: payment.id,
        sale_id: null,
        return_id: null,
        balance_before: currentCredit,
        balance_after: nextCredit,
        source: `سند قبض رقم ${receiptNumber}`,
        idempotency_key: `${receiptNumber}:credit_add`,
        notes: debtApplied > 0 ? 'فائض سداد دين محفوظ كرصيد دائن للعميل' : 'دفعة مقدمة محفوظة كرصيد دائن للعميل',
      });
      if (tx) creditTxs.unshift(tx);
      ledger.unshift({
        id: nextLedgerId(),
        store_id, customer_id: customerId, date, reference: receiptNumber,
        description: `إضافة رصيد دائن للعميل (فائض سداد) - ${options.method || 'نقداً'}`, debit: 0, credit: creditAdded,
        kind: 'credit_added', source_id: payment.id,
      });
    }
    this.persist({
      ...this.state,
      customer_payments: [payment, ...payments],
      sales: updatedSales,
      customers: updatedCustomers,
      customer_ledger: ledger,
      customer_credit_transactions: creditTxs,
    });
    return payment;
  }

  public getCustomerPayments(store_id: number, customerId?: number): CustomerPayment[] {
    return (this.state.customer_payments || []).filter((p) => p.store_id === store_id && (!customerId || p.customer_id === customerId));
  }

  public getCustomerLedger(store_id: number, customerId: number): CustomerLedgerEntry[] {
    const existing = (this.state.customer_ledger || []).filter((e) => e.store_id === store_id && e.customer_id === customerId);
    const customer = this.getCustomerById(store_id, customerId);
    if (existing.length || !customer) return [...existing].sort((a, b) => a.date.localeCompare(b.date));
    const entries: CustomerLedgerEntry[] = [];
    if (customer.opening_balance) entries.push({ id: 1, store_id, customer_id: customerId, date: customer.opening_balance_date || customer.registered_at || '', reference: `OPEN-${customerId}`, description: 'رصيد افتتاحي', debit: customer.opening_balance, credit: 0, kind: 'opening_balance' });
    this.getCustomerSales(store_id, customerId).forEach((sale) => {
      if (sale.remaining_amount > 0) entries.push({ id: entries.length + 1, store_id, customer_id: customerId, date: sale.created_at, reference: `INV-${sale.id}`, description: 'فاتورة بيع آجلة', debit: sale.remaining_amount, credit: 0, kind: 'invoice', source_id: sale.id });
    });
    this.getReturns(store_id).filter((r) => r.customer_id === customerId).forEach((r) => entries.push({ id: entries.length + 1, store_id, customer_id: customerId, date: r.created_at, reference: `RET-${r.id}`, description: 'مرتجع معتمد', debit: 0, credit: r.amount, kind: 'return', source_id: r.id }));
    this.getCustomerPayments(store_id, customerId).forEach((p) => entries.push({ id: entries.length + 1, store_id, customer_id: customerId, date: p.created_at, reference: p.receipt_number, description: 'سند قبض', debit: 0, credit: p.amount, kind: 'payment', source_id: p.id }));
    return entries.sort((a, b) => a.date.localeCompare(b.date));
  }

  public getCustomerSummary(store_id: number, customerId: number) {
    const customer = this.getCustomerById(store_id, customerId);
    const sales = this.getCustomerSales(store_id, customerId);
    const returns = this.getReturns(store_id).filter((r) => r.customer_id === customerId);
    const payments = this.getCustomerPayments(store_id, customerId);
    const ledger = this.getCustomerLedger(store_id, customerId);
    let balance = 0;
    ledger.forEach((entry) => { balance += entry.debit - entry.credit; });
    const unpaid = sales.filter((s) => s.remaining_amount > 0);
    return {
      customer, totalInvoices: sales.reduce((n, s) => n + s.total_amount, 0), paidAtSale: sales.reduce((n, s) => n + s.paid_amount, 0),
      totalPayments: payments.reduce((n, p) => n + p.amount, 0), totalReturns: returns.reduce((n, r) => n + r.amount, 0),
      currentBalance: balance > 0 ? balance : Math.max(0, customer?.total_debt || 0), unpaidInvoiceCount: unpaid.length,
      availableCredit: Math.max(0, (customer?.credit_limit || 0) - (customer?.total_debt || 0)),
      firstPurchase: sales.length ? sales.map((s) => s.created_at).sort()[0] : undefined,
      lastPurchase: customer?.last_purchase_at || (sales.length ? sales.map((s) => s.created_at).sort().at(-1) : undefined),
      lastPayment: customer?.last_payment_at || (payments.length ? payments.map((p) => p.created_at).sort().at(-1) : undefined),
      nextDue: customer?.next_due_at,
    };
  }

  public createCustomerPaymentPlan(store_id: number, params: {customerId: number; saleId?: number; title: string; notes?: string; installments: {amount: number; dueDate: string}[]}) {
    const customer = this.getCustomerById(store_id, params.customerId);
    if (!customer) throw new Error('العميل غير موجود');
    if (!params.installments.length || params.installments.some((i) => i.amount <= 0 || !i.dueDate)) throw new Error('بيانات الدفعات غير صالحة');
    const today = new Date();
    const plans = this.state.customer_payment_plans || [];
    const id = plans.length ? Math.max(...plans.map((p) => p.id)) + 1 : 1;
    let installmentId = 1;
    const plan: CustomerPaymentPlan = { id, store_id, customer_id: params.customerId, sale_id: params.saleId,
      title: params.title.trim() || 'جدول سداد', notes: params.notes?.trim() || '', created_at: today.toISOString(),
      installments: params.installments.map((i) => ({ id: installmentId++, amount: i.amount, due_date: i.dueDate, paid_amount: 0,
        status: new Date(i.dueDate).getTime() <= today.getTime() ? 'مستحقة اليوم' : 'لم يحن موعدها' })) };
    this.persist({ ...this.state, customer_payment_plans: [plan, ...plans], customers: this.state.customers.map((c) => c.id === params.customerId ? { ...c, next_due_at: params.installments.map((i) => i.dueDate).sort()[0] } : c) });
    return plan;
  }

  public payCustomerInstallment(store_id: number, planId: number, installmentId: number, amount: number, method: CustomerPayment['method'] = 'نقداً') {
    const plans = this.state.customer_payment_plans || [];
    const plan = plans.find((p) => p.store_id === store_id && p.id === planId);
    if (!plan) throw new Error('جدول السداد غير موجود');
    const installment = plan.installments.find((i) => i.id === installmentId);
    if (!installment) throw new Error('الدفعة غير موجودة');
    const remaining = installment.amount - installment.paid_amount;
    if (amount <= 0 || amount > remaining + 1e-9) throw new Error('مبلغ الدفعة غير صالح');
    const payment = this.payCustomerDebt(store_id, plan.customer_id, amount, { method, saleIds: plan.sale_id ? [plan.sale_id] : [] });
    const updatedPlans = plans.map((p) => p.id === planId ? { ...p, installments: p.installments.map((i) => {
      if (i.id !== installmentId) return i;
      const paidAmount = i.paid_amount + amount;
      return { ...i, paid_amount: paidAmount, paid_at: new Date().toISOString(), status: paidAmount >= i.amount ? 'مسددة بالكامل' as const : 'مسددة جزئياً' as const };
    }) } : p);
    this.persist({ ...this.state, customer_payment_plans: updatedPlans });
    return payment;
  }

  public getCustomerPaymentPlans(store_id: number, customerId?: number) { return (this.state.customer_payment_plans || []).filter((p) => p.store_id === store_id && (!customerId || p.customer_id === customerId)); }

  public addCustomerCommunication(store_id: number, data: Omit<CustomerCommunication, 'id' | 'sync_id'>) {
    const records = this.state.customer_communications || [];
    const record: CustomerCommunication = { ...data, id: records.length ? Math.max(...records.map((r) => r.id)) + 1 : 1 };
    this.persist({ ...this.state, customer_communications: [record, ...records], customers: this.state.customers.map((c) => c.id === data.customer_id && c.store_id === store_id
      ? { ...c, next_due_at: data.follow_up_at || data.expected_payment_date || c.next_due_at } : c) });
    return record;
  }

  public getCustomerCommunications(store_id: number, customerId?: number) { return (this.state.customer_communications || []).filter((r) => r.store_id === store_id && (!customerId || r.customer_id === customerId)); }

  public archiveCustomer(store_id: number, customerId: number) { this.updateCustomer(store_id, customerId, { status: 'archived' }); }

  public deleteCustomerSafely(store_id: number, customerId: number) {
    this.assertStoreWritable(store_id);
    const customer = this.getCustomerById(store_id, customerId);
    if (!customer) throw new Error('العميل غير موجود في هذا المتجر');
    const hasHistory = customer.total_debt > 0 || Number(customer.opening_balance || 0) > 0
      || this.getCustomerSales(store_id, customerId).length > 0
      || this.getCustomerPayments(store_id, customerId).length > 0
      || this.getReturns(store_id).some((r) => r.customer_id === customerId)
      || (this.state.customer_ledger || []).some((entry) => entry.store_id === store_id && entry.customer_id === customerId)
      || (this.state.customer_payment_plans || []).some((plan) => plan.store_id === store_id && plan.customer_id === customerId)
      || (this.state.customer_communications || []).some((entry) => entry.store_id === store_id && entry.customer_id === customerId);
    if (hasHistory) throw new Error('لا يمكن حذف عميل له سجلات مالية؛ استخدم الأرشفة أو دمج الحسابات');
    const newState = { ...this.state, customers: this.state.customers.filter((c) => !(c.store_id === store_id && c.id === customerId)) };
    this.tombstone(newState, store_id, 'customer', customer.sync_id);
    this.persist(newState);
  }

  public mergeCustomers(store_id: number, primaryId: number, mergedId: number, reason = '') {
    if (primaryId === mergedId) throw new Error('اختر حسابين مختلفين');
    const primary = this.getCustomerById(store_id, primaryId);
    const merged = this.getCustomerById(store_id, mergedId);
    if (!primary || !merged) throw new Error('أحد الحسابين غير موجود');
    const records = this.state.customer_merge_records || [];
    const mergeId = records.length ? Math.max(...records.map((r) => r.id)) + 1 : 1;
    const record: CustomerMergeRecord = { id: mergeId, store_id, primary_customer_id: primaryId, merged_customer_id: mergedId, merged_customer_snapshot: merged, created_at: new Date().toISOString(), reason };
    const combinedDebt = roundMoney(primary.total_debt + merged.total_debt);
    const primaryCredit = roundMoney(Math.max(0, primary.credit_balance || 0));
    const mergedCredit = roundMoney(Math.max(0, merged.credit_balance || 0));
    const combinedCredit = roundMoney(primaryCredit + mergedCredit);
    const updatedCustomers = this.state.customers
      .filter((c) => !(c.store_id === store_id && c.id === mergedId))
      .map((c) => c.id === primaryId && c.store_id === store_id ? { ...c, total_debt: combinedDebt, credit_balance: combinedCredit } : c);
    const sales = this.state.sales.map((s) => s.store_id === store_id && s.customer_id === mergedId ? { ...s, customer_id: primaryId, customer_name: primary.name } : s);
    const returns = this.state.returns.map((r) => r.store_id === store_id && r.customer_id === mergedId ? { ...r, customer_id: primaryId } : r);
    const payments = (this.state.customer_payments || []).map((p) => p.store_id === store_id && p.customer_id === mergedId ? { ...p, customer_id: primaryId } : p);
    const ledger = (this.state.customer_ledger || []).map((e) => e.store_id === store_id && e.customer_id === mergedId ? { ...e, customer_id: primaryId } : e);
    const creditTxs = (this.state.customer_credit_transactions || []).map((tx) => tx.store_id === store_id && tx.customer_id === mergedId ? { ...tx, customer_id: primaryId } : tx);
    if (mergedCredit > 0) {
      const tx = this.buildNextCreditTx(creditTxs, {
        store_id,
        customer_id: primaryId,
        kind: 'merge_transfer',
        amount: mergedCredit,
        created_at: record.created_at,
        sale_id: null,
        payment_id: null,
        return_id: null,
        balance_before: primaryCredit,
        balance_after: combinedCredit,
        source: `دمج العميل رقم ${mergedId}`,
        idempotency_key: `MERGE-${mergeId}:credit_transfer`,
        notes: `تحويل الرصيد الدائن من العميل ${merged.name} (#${mergedId})`,
      });
      if (tx) creditTxs.unshift(tx);
    }
    ledger.unshift({ id: ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1, store_id, customer_id: primaryId, date: record.created_at, reference: `MERGE-${mergeId}`, description: `دمج العميل رقم ${mergedId}`, debit: 0, credit: 0, kind: 'merge', source_id: mergeId });
    const newState = { ...this.state, customers: updatedCustomers, sales, returns,
      customer_payments: payments, customer_ledger: ledger,
      customer_credit_transactions: creditTxs,
      customer_payment_plans: (this.state.customer_payment_plans || []).map((p) => p.store_id === store_id && p.customer_id === mergedId ? { ...p, customer_id: primaryId } : p),
      customer_communications: (this.state.customer_communications || []).map((c) => c.store_id === store_id && c.customer_id === mergedId ? { ...c, customer_id: primaryId } : c),
      customer_merge_records: [...records, record] };
    this.tombstone(newState, store_id, 'customer', merged.sync_id);
    this.persist(newState);
    return record;
  }

  // --- Store expense records ---
  public getExpenses(store_id: number): Expense[] {
    return (this.state.expenses || []).filter((expense) => expense.store_id === store_id).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  }

  public insertExpense(data: Omit<Expense, 'id' | 'created_at'>): Expense {
    this.assertStoreWritable(data.store_id);
    if (!Number.isFinite(data.amount) || data.amount <= 0 || !data.category.trim() || !data.date) throw new Error('أدخل تصنيفاً ومبلغاً وتاريخاً صحيحاً للمصروف');
    const records = this.state.expenses || [];
    const id = records.length ? Math.max(...records.map((expense) => expense.id)) + 1 : 1;
    const activeShift = this.getActiveDrawerShift(data.store_id);
    const record: Expense = { ...data, id, created_at: new Date().toISOString(), operator_name: activeShift?.operator_name, shift_id: activeShift?.id };
    this.persist({ ...this.state, expenses: [...records, record] });
    return record;
  }

  public updateExpense(store_id: number, expenseId: number, updates: Partial<Expense>): void {
    this.assertStoreWritable(store_id);
    const records = this.state.expenses || [];
    const updated = records.map((expense) => expense.store_id === store_id && expense.id === expenseId ? { ...expense, ...updates, id: expense.id, store_id: expense.store_id } : expense);
    this.persist({ ...this.state, expenses: updated });
  }

  public deleteExpense(store_id: number, expenseId: number): void {
    this.assertStoreWritable(store_id);
    const expense = (this.state.expenses || []).find((item) => item.store_id === store_id && item.id === expenseId);
    if (!expense) return;
    const newState = { ...this.state, expenses: (this.state.expenses || []).filter((item) => item.store_id !== store_id || item.id !== expenseId) };
    this.tombstone(newState, store_id, 'expense', expense.sync_id);
    this.persist(newState);
  }

  // --- Sales & Sale Items operations ---
  public insertFreeCustomerInvoice(storeId: number, customerId: number, params: { description: string; totalAmount: number; paidAmount?: number; paymentType?: 'نقداً' | 'آجل' | 'شبكة'; date?: string; idempotencyKey?: string }): Sale {
    const customer = this.getCustomerById(storeId, customerId);
    if (!customer) throw new Error('العميل غير موجود');
    const idempotentSale = params.idempotencyKey && this.state.sales.find((sale) =>
      sale.store_id === storeId && sale.customer_id === customerId && sale.idempotency_key === params.idempotencyKey,
    );
    if (idempotentSale) return idempotentSale;
    const description = params.description.trim();
    const total = Number(params.totalAmount);
    const paid = Math.max(0, Number(params.paidAmount) || 0);
    if (!description) throw new Error('يرجى إدخال وصف الفاتورة الحرة');
    if (!Number.isFinite(total) || total <= 0) throw new Error('قيمة الفاتورة غير صالحة');
    if (paid > total + 1e-9) throw new Error('المبلغ المدفوع لا يمكن أن يتجاوز قيمة الفاتورة');
    const afterPaid = roundMoney(Math.max(0, total - paid));
    const creditBefore = roundMoney(Math.max(0, customer.credit_balance || 0));
    const isCreditFlow = (params.paymentType || 'آجل') === 'آجل' || afterPaid > 0;
    const creditUsed = isCreditFlow ? roundMoney(Math.min(creditBefore, afterPaid)) : 0;
    const remaining = roundMoney(Math.max(0, afterPaid - creditUsed));
    const creditAfter = roundMoney(Math.max(0, creditBefore - creditUsed));
    if (customer.status === 'suspended' || customer.status === 'archived') throw new Error('العميل موقوف ولا يسمح بإضافة فاتورة آجلة له');
    if (remaining > 0 && customer.total_debt + remaining > (customer.credit_limit || 50000) && !customer.allow_credit_override) {
      throw new Error('تم تجاوز الحد الائتماني للعميل ولا يسمح بإضافة فاتورة آجلة');
    }
    const now = params.date ? new Date(`${params.date}T12:00:00`) : new Date();
    const formattedDate = `${now.toISOString().split('T')[0]} ${now.toTimeString().split(' ')[0]}`;
    const id = this.state.sales.length ? Math.max(...this.state.sales.map((s) => s.id)) + 1 : 101;
    const activeShift = this.getActiveDrawerShift(storeId);
    const sale: Sale = {
      id,
      store_id: storeId,
      customer_id: customerId,
      customer_name: customer.name,
      total_amount: total,
      discount_amount: 0,
      paid_amount: paid,
      initial_paid_amount: paid,
      remaining_amount: remaining,
      payment_type: params.paymentType || 'آجل',
      notes: description,
      is_free_invoice: true,
      ...(creditUsed > 0 || creditBefore > 0 ? { credit_balance_before: creditBefore, credit_balance_used: creditUsed, credit_balance_after: creditAfter } : {}),
      idempotency_key: params.idempotencyKey,
      created_at: formattedDate,
      operator_name: activeShift?.operator_name,
      shift_id: activeShift?.id,
    };
    const ledger = [...(this.state.customer_ledger || [])];
    const nextLedgerId = () => ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1;
    ledger.unshift({ id: nextLedgerId(), store_id: storeId, customer_id: customerId, date: formattedDate, reference: `FREE-${id}`, description: `فاتورة حرة: ${description}`, debit: total, credit: 0, kind: 'invoice', source_id: id });
    if (paid > 0) ledger.unshift({ id: nextLedgerId(), store_id: storeId, customer_id: customerId, date: formattedDate, reference: `FREE-${id}`, description: `مدفوع عند فاتورة حرة: ${description}`, debit: 0, credit: paid, kind: 'payment', source_id: id });
    const creditTxs = [...(this.state.customer_credit_transactions || [])];
    if (creditUsed > 0) {
      const tx = this.buildNextCreditTx(creditTxs, {
        store_id: storeId,
        customer_id: customerId,
        kind: 'invoice_credit_used',
        amount: creditUsed,
        created_at: formattedDate,
        sale_id: id,
        payment_id: null,
        return_id: null,
        balance_before: creditBefore,
        balance_after: creditAfter,
        source: `فاتورة حرة رقم FREE-${id}`,
        idempotency_key: `${params.idempotencyKey || `FREE-${id}`}:credit_use`,
        notes: `استخدام رصيد دائن لتسديد فاتورة حرة: ${description}`,
      });
      if (tx) creditTxs.unshift(tx);
      ledger.unshift({ id: nextLedgerId(), store_id: storeId, customer_id: customerId, date: formattedDate, reference: `FREE-${id}`, description: `خصم من الرصيد الدائن للفاتورة الحرة`, debit: 0, credit: creditUsed, kind: 'credit_used', source_id: id });
    }
    const customers = this.state.customers.map((c) => c.id === customerId && c.store_id === storeId
      ? { ...c, total_debt: roundMoney(Math.max(0, c.total_debt + remaining)), credit_balance: creditAfter, last_purchase_at: formattedDate, next_due_at: remaining > 0 ? (c.next_due_at || (() => { const due = new Date(now); due.setDate(due.getDate() + (c.payment_term_days || 30)); return due.toISOString().slice(0, 10); })()) : c.next_due_at }
      : c);
    this.persist({ ...this.state, sales: [sale, ...this.state.sales], customers, customer_ledger: ledger, customer_credit_transactions: creditTxs });
    return sale;
  }

  public insertManualCreditInvoice(storeId: number, params: {
    customerId?: number | null;
    customerName?: string;
    items: Array<{ product_id?: number; product_name: string; qty?: number; price?: number; price_entered?: boolean }>;
    totalAmount?: number;
    paidAmount?: number;
    notes?: string;
    date?: string;
    idempotencyKey?: string;
    isFreeInvoice?: boolean;
  }): { sale: Sale; items: SaleItem[]; customer: Customer; customerCreated?: Customer } {
    if (params.idempotencyKey) {
      const existing = this.state.sales.find((s) => s.store_id === storeId && s.idempotency_key === params.idempotencyKey);
      if (existing) {
        const cust = this.getCustomerById(storeId, existing.customer_id || 0)!;
        return { sale: existing, items: this.getSaleItems(existing.id), customer: cust };
      }
    }

    let customers = [...this.state.customers];
    let customer: Customer | undefined;
    let customerCreated: Customer | undefined;

    if (params.customerId) {
      customer = customers.find((c) => c.store_id === storeId && c.id === params.customerId);
    } else if (params.customerName && params.customerName.trim()) {
      const trimmed = params.customerName.trim();
      customer = customers.find((c) => c.store_id === storeId && c.name.trim().toLowerCase() === trimmed.toLowerCase());
      if (!customer) {
        const created = this.insertCustomer(storeId, trimmed, '', 0);
        customers = [...this.state.customers];
        customer = created;
        customerCreated = created;
      }
    }

    if (!customer) throw new Error('يرجى اختيار العميل أو إدخال اسم الزبون');
    if (customer.status === 'suspended' || customer.status === 'archived' || customer.category === 'موقوف') {
      throw new Error('العميل موقوف حالياً ولا يسمح بإصدار فاتورة آجلة له إلا بعد إخراجه من الموقوفين');
    }

    const cleanItems = (params.items || [])
      .map((item) => ({
        product_id: Number(item.product_id) || 0,
        product_name: (item.product_name || '').trim(),
        qty: Number.isFinite(Number(item.qty)) && Number(item.qty) > 0 ? Number(item.qty) : 1,
        price: Number.isFinite(Number(item.price)) && Number(item.price) >= 0 ? Number(item.price) : 0,
        price_entered: item.price_entered ?? (item.price !== undefined && Number(item.price) > 0),
      }))
      .filter((item) => item.product_name.length > 0);

    const itemsSum = cleanItems.reduce((sum, item) => sum + item.qty * item.price, 0);
    const total = Number.isFinite(Number(params.totalAmount)) && Number(params.totalAmount) > 0
      ? Number(params.totalAmount)
      : itemsSum;
    if (!Number.isFinite(total) || total <= 0) {
      throw new Error('يرجى إدخال قيمة الأصناف أو المبلغ الإجمالي للفاتورة');
    }

    const paid = roundMoney(Math.max(0, Number(params.paidAmount) || 0));
    if (paid > total + 1e-9) throw new Error('المبلغ المدفوع لا يمكن أن يتجاوز إجمالي الفاتورة');
    const afterPaid = roundMoney(Math.max(0, total - paid));
    const creditBefore = roundMoney(Math.max(0, customer.credit_balance || 0));
    const creditUsed = roundMoney(Math.min(creditBefore, afterPaid));
    const remaining = roundMoney(Math.max(0, afterPaid - creditUsed));
    const creditAfter = roundMoney(Math.max(0, creditBefore - creditUsed));

    const creditLimit = customer.credit_limit ?? 50000;
    if (remaining > 0 && customer.total_debt + remaining > creditLimit && !customer.allow_credit_override) {
      throw new Error(`تم تجاوز الحد الائتماني (${creditLimit}). يمكنك تفعيل "سماح بمواصلة البيع الآجل" من بطاقة العميل`);
    }

    const now = params.date ? new Date(`${params.date}T${new Date().toTimeString().slice(0, 8)}`) : new Date();
    const formattedDate = `${now.toISOString().split('T')[0]} ${now.toTimeString().split(' ')[0]}`;
    const newSaleId = this.state.sales.length ? Math.max(...this.state.sales.map((s) => s.id)) + 1 : 101;
    const activeShift = this.getActiveDrawerShift(storeId);
    const trimmedNotes = params.notes?.trim() || undefined;

    const sale: Sale = {
      id: newSaleId,
      store_id: storeId,
      customer_id: customer.id,
      customer_name: customer.name,
      total_amount: total,
      discount_amount: 0,
      paid_amount: paid,
      initial_paid_amount: paid,
      remaining_amount: remaining,
      payment_type: afterPaid > 0 ? 'آجل' : 'نقداً',
      notes: trimmedNotes,
      ...(creditUsed > 0 || creditBefore > 0 ? { credit_balance_before: creditBefore, credit_balance_used: creditUsed, credit_balance_after: creditAfter } : {}),
      ...(params.isFreeInvoice ? { is_free_invoice: true } : {}),
      idempotency_key: params.idempotencyKey,
      created_at: formattedDate,
      operator_name: activeShift?.operator_name,
      shift_id: activeShift?.id,
    };

    let itemSeq = this.state.sale_items.length ? Math.max(...this.state.sale_items.map((i) => i.id)) + 1 : 1;
    const fallbackItems = cleanItems.length
      ? cleanItems
      : [{ product_id: 0, product_name: trimmedNotes || 'فاتورة آجلة', qty: 1, price: total, price_entered: true }];

    const newSaleItems: SaleItem[] = fallbackItems.map((it) => ({
      id: itemSeq++,
      sale_id: newSaleId,
      product_id: it.product_id,
      product_name: it.product_name,
      qty: it.qty,
      price: it.price,
      price_entered: it.price_entered,
    }));

    // Synchronize inventory only for linked inventory products that have enough stock
    const updatedProducts = this.state.products.map((p) => {
      if (p.store_id !== storeId || p.is_active !== 1) return p;
      const matched = newSaleItems.filter((it) => it.product_id === p.id);
      if (!matched.length) return p;
      const totalQty = matched.reduce((sum, it) => sum + it.qty, 0);
      if (p.quantity >= totalQty) {
        return { ...p, quantity: Math.max(0, p.quantity - totalQty) };
      }
      return p;
    });

    const ledger = [...(this.state.customer_ledger || [])];
    const nextLedgerId = () => ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1;
    ledger.unshift({
      id: nextLedgerId(),
      store_id: storeId,
      customer_id: customer.id,
      date: formattedDate,
      reference: `INV-${newSaleId}`,
      description: trimmedNotes ? `فاتورة آجلة: ${trimmedNotes}` : 'فاتورة بيع آجلة',
      debit: total,
      credit: 0,
      kind: 'invoice',
      source_id: newSaleId,
    });
    if (paid > 0) {
      ledger.unshift({
        id: nextLedgerId(),
        store_id: storeId,
        customer_id: customer.id,
        date: formattedDate,
        reference: `INV-${newSaleId}`,
        description: 'مدفوع عند الفاتورة',
        debit: 0,
        credit: paid,
        kind: 'payment',
        source_id: newSaleId,
      });
    }

    const creditTxs = [...(this.state.customer_credit_transactions || [])];
    if (creditUsed > 0) {
      const tx = this.buildNextCreditTx(creditTxs, {
        store_id: storeId,
        customer_id: customer.id,
        kind: 'invoice_credit_used',
        amount: creditUsed,
        created_at: formattedDate,
        sale_id: newSaleId,
        payment_id: null,
        return_id: null,
        balance_before: creditBefore,
        balance_after: creditAfter,
        source: `فاتورة آجلة رقم INV-${newSaleId}`,
        idempotency_key: `${params.idempotencyKey || `INV-${newSaleId}`}:credit_use`,
        notes: 'استخدام تلقائي من الرصيد الدائن لتغطية الفاتورة الآجلة',
      });
      if (tx) creditTxs.unshift(tx);
      ledger.unshift({
        id: nextLedgerId(),
        store_id: storeId,
        customer_id: customer.id,
        date: formattedDate,
        reference: `INV-${newSaleId}`,
        description: `خصم من الرصيد الدائن (المتبقي بعده: ${creditAfter})`,
        debit: 0,
        credit: creditUsed,
        kind: 'credit_used',
        source_id: newSaleId,
      });
    }

    const updatedCustomers = customers.map((c) => {
      if (c.id === customer!.id && c.store_id === storeId) {
        const nextDue = c.next_due_at || (() => {
          const due = new Date(now);
          due.setDate(due.getDate() + (c.payment_term_days || 30));
          return due.toISOString().slice(0, 10);
        })();
        return {
          ...c,
          total_debt: roundMoney(Math.max(0, c.total_debt + remaining)),
          credit_balance: creditAfter,
          last_purchase_at: formattedDate,
          next_due_at: remaining > 0 ? nextDue : c.next_due_at,
        };
      }
      return c;
    });

    this.persist({
      ...this.state,
      sales: [sale, ...this.state.sales],
      sale_items: [...this.state.sale_items, ...newSaleItems],
      products: updatedProducts,
      customers: updatedCustomers,
      customer_ledger: ledger,
      customer_credit_transactions: creditTxs,
    });

    return {
      sale,
      items: newSaleItems,
      customer: updatedCustomers.find((c) => c.id === customer!.id)!,
      customerCreated,
    };
  }

  public insertFreePosInvoice(storeId: number, params: {
    customerId?: number | null;
    customerName?: string;
    details: string;
    amount: number;
    paymentType: 'نقداً' | 'آجل';
    idempotencyKey?: string;
  }): { sale: Sale; items: SaleItem[]; customer?: Customer; customerCreated?: Customer } {
    this.assertStoreWritable(storeId);
    const details = (params.details || '').trim();
    const total = Number(params.amount);
    if (!details) throw new Error('يرجى إدخال تفاصيل الفاتورة الحرة');
    if (!Number.isFinite(total) || total <= 0) throw new Error('يرجى إدخال مبلغ صحيح أكبر من صفر');

    if (params.paymentType === 'آجل') {
      const typedName = (params.customerName || '').trim();
      if (!params.customerId && !typedName) {
        throw new Error('الفاتورة الحرة الآجلة تتطلب اختيار أو إدخال اسم العميل');
      }
      return this.insertManualCreditInvoice(storeId, {
        customerId: params.customerId,
        customerName: typedName,
        items: [{ product_id: 0, product_name: details, qty: 1, price: total, price_entered: true }],
        totalAmount: total,
        paidAmount: 0,
        notes: details,
        idempotencyKey: params.idempotencyKey,
        isFreeInvoice: true,
      });
    }

    const now = new Date();
    const formattedDate = `${now.toISOString().split('T')[0]} ${now.toTimeString().split(' ')[0]}`;
    const newSaleId = this.state.sales.length ? Math.max(...this.state.sales.map((s) => s.id)) + 1 : 101;
    const activeShift = this.getActiveDrawerShift(storeId);
    let resolvedCustomer: Customer | undefined;
    let resolvedName = params.customerName?.trim() || undefined;
    if (params.customerId) {
      resolvedCustomer = this.getCustomerById(storeId, params.customerId) || undefined;
      if (resolvedCustomer) resolvedName = resolvedCustomer.name;
    }

    const sale: Sale = {
      id: newSaleId,
      store_id: storeId,
      customer_id: resolvedCustomer?.id ?? null,
      customer_name: resolvedName,
      total_amount: total,
      discount_amount: 0,
      paid_amount: total,
      initial_paid_amount: total,
      remaining_amount: 0,
      payment_type: 'نقداً',
      notes: details,
      is_free_invoice: true,
      idempotency_key: params.idempotencyKey,
      created_at: formattedDate,
      operator_name: activeShift?.operator_name,
      shift_id: activeShift?.id,
    };

    const itemSeq = this.state.sale_items.length ? Math.max(...this.state.sale_items.map((i) => i.id)) + 1 : 1;
    const saleItem: SaleItem = {
      id: itemSeq,
      sale_id: newSaleId,
      product_id: 0,
      product_name: details,
      qty: 1,
      price: total,
      price_entered: true,
    };

    const ledger = [...(this.state.customer_ledger || [])];
    if (resolvedCustomer) {
      const nextLedgerId = () => (ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1);
      ledger.unshift({
        id: nextLedgerId(),
        store_id: storeId,
        customer_id: resolvedCustomer.id,
        date: formattedDate,
        reference: `FREE-${newSaleId}`,
        description: `فاتورة حرة نقدية: ${details}`,
        debit: total,
        credit: 0,
        kind: 'invoice',
        source_id: newSaleId,
      });
      ledger.unshift({
        id: nextLedgerId(),
        store_id: storeId,
        customer_id: resolvedCustomer.id,
        date: formattedDate,
        reference: `FREE-${newSaleId}`,
        description: 'مدفوع نقداً عند الفاتورة الحرة',
        debit: 0,
        credit: total,
        kind: 'payment',
        source_id: newSaleId,
      });
    }

    this.persist({
      ...this.state,
      sales: [sale, ...this.state.sales],
      sale_items: [...this.state.sale_items, saleItem],
      customer_ledger: ledger,
    });

    return { sale, items: [saleItem], customer: resolvedCustomer };
  }

  public completeSale(params: {
    store_id: number;
    customer_id: number | null;
    new_customer_name?: string;
    total_amount: number;
    discount_amount?: number;
    paid_amount: number;
    remaining_amount: number;
    payment_type: PaymentMethod;
    payment_splits?: PaymentSplit[];
    credit_override?: { approved: boolean; approver: string; reason: string };
    items: { product_id: number; product_name?: string; qty: number; price: number }[];
  }): { sale: Sale; items: SaleItem[]; customerCreated?: Customer } {
    this.assertStoreWritable(params.store_id);
    if (!params.items.length || params.items.some(i => !Number.isFinite(i.qty) || i.qty <= 0 || !Number.isFinite(i.price) || i.price < 0)) throw new Error('يوجد صنف بكمية أو سعر غير صحيح');
    const discountAmount = params.discount_amount ?? 0;
    if (!Number.isFinite(discountAmount) || discountAmount < 0) throw new Error('قيمة الخصم غير صالحة');
    const productIds = new Set<number>();
    let grossSubtotal = 0;
    for (const item of params.items) {
      if (productIds.has(item.product_id)) throw new Error('يوجد صنف مكرر في السلة؛ حدّث الكمية في سطر الصنف نفسه');
      productIds.add(item.product_id);
      const product = this.state.products.find(p => p.id === item.product_id && p.store_id === params.store_id && p.is_active === 1);
      if (!product) throw new Error('أحد الأصناف لم يعد متاحاً');
      if (!Number.isFinite(product.quantity) || item.qty > product.quantity + 1e-9) throw new Error(`المخزون غير كافٍ للصنف ${product.name} (المتاح ${product.quantity})`);
      grossSubtotal += item.qty * item.price;
    }
    if (discountAmount > grossSubtotal + 1e-9) throw new Error('الخصم أكبر من إجمالي الأصناف');
    const expectedTotal = Math.round((grossSubtotal - discountAmount) * 100) / 100;
    if (!Number.isFinite(params.total_amount) || params.total_amount < 0 || Math.abs(params.total_amount - expectedTotal) > 0.01) throw new Error('إجمالي الفاتورة لا يطابق الأصناف والخصم');
    if (!Number.isFinite(params.paid_amount) || params.paid_amount < 0 || params.paid_amount > params.total_amount + 0.01) throw new Error('المبلغ المدفوع يجب أن يكون بين صفر وإجمالي الفاتورة');
    const expectedRemaining = Math.round(Math.max(0, params.total_amount - params.paid_amount) * 100) / 100;
    if (!Number.isFinite(params.remaining_amount) || params.remaining_amount < 0 || Math.abs(params.remaining_amount - expectedRemaining) > 0.01) throw new Error('المبلغ المتبقي غير متوافق مع الإجمالي والمدفوع');
    if ((params.payment_type === 'نقداً' || params.payment_type === 'شبكة' || params.payment_type === 'تحويل بنكي') && expectedRemaining > 0.01) {
      throw new Error('الفاتورة ذات المبلغ المتبقي يجب تسجيلها كبيع آجل أو دفع مختلط');
    }
    let normalizedSplits: PaymentSplit[] | undefined;
    if (params.payment_type === 'دفع مختلط') {
      if (!params.payment_splits || !params.payment_splits.length) {
        throw new Error('يرجى إدخال تفاصيل تقسيم الدفع المختلط');
      }
      const splitResult = resolveSalePaymentBreakdown({
        total_amount: params.total_amount,
        paid_amount: params.paid_amount,
        remaining_amount: params.remaining_amount,
        payment_type: params.payment_type,
        payment_splits: params.payment_splits,
        validateStrict: true,
      });
      const nonCreditPaid = roundMoney(splitResult.cashPaid + splitResult.networkPaid + splitResult.bankPaid);
      if (Math.abs(nonCreditPaid - roundMoney(params.paid_amount)) > 0.01) {
        throw new Error('مجموع المدفوع في الدفع المختلط لا يطابق المبلغ المدفوع بالفاتورة');
      }
      normalizedSplits = splitResult.normalizedSplits;
    }
    const now = new Date();
    const formattedDate = `${now.toISOString().split('T')[0]} ${now.toTimeString().split(' ')[0]}`;

    let activeCustomerId = params.customer_id;
    let customerName = '';
    let updatedCustomers = [...this.state.customers];
    let customerCreated: Customer | undefined;

    // Check if new customer name is provided and needs auto-creation (especially for credit sale)
    if (!activeCustomerId && params.new_customer_name && params.new_customer_name.trim()) {
      const trimmedName = params.new_customer_name.trim();
      const existing = updatedCustomers.find(
        (c) => c.store_id === params.store_id && c.name.toLowerCase() === trimmedName.toLowerCase()
      );
      if (existing) {
        activeCustomerId = existing.id;
        customerName = existing.name;
      } else {
        const newCustId = updatedCustomers.length ? Math.max(...updatedCustomers.map((c) => c.id)) + 1 : 1;
        const newCust: Customer = {
          id: newCustId,
          store_id: params.store_id,
          name: trimmedName,
          phone: '',
          total_debt: 0,
        };
        updatedCustomers.push(newCust);
        activeCustomerId = newCust.id;
        customerName = newCust.name;
        customerCreated = newCust;
      }
    } else if (activeCustomerId) {
      const c = updatedCustomers.find((cust) => cust.id === activeCustomerId && cust.store_id === params.store_id);
      if (c) customerName = c.name;
    }

    if (activeCustomerId && !customerName) throw new Error('العميل المحدد غير موجود في هذا المتجر');
    if (expectedRemaining > 0.01 && !activeCustomerId) throw new Error('يجب ربط المبلغ المتبقي بحساب عميل');

    if (activeCustomerId && params.remaining_amount > 0) {
      const creditCustomer = updatedCustomers.find((c) => c.id === activeCustomerId && c.store_id === params.store_id);
      if (creditCustomer) {
        const limit = creditCustomer.credit_limit ?? 50000;
        const nextDebt = creditCustomer.total_debt + params.remaining_amount;
        if (nextDebt > limit && !params.credit_override?.approved) {
          throw new Error(`تم تجاوز الحد الائتماني (${limit}). يلزم موافقة مخولة لتأكيد البيع الآجل`);
        }
        if (nextDebt > limit && params.credit_override?.approved && (!params.credit_override.approver || !params.credit_override.reason)) {
          throw new Error('يجب تسجيل اسم المستخدم وسبب موافقة تجاوز الحد الائتماني');
        }
        if (creditCustomer.status === 'suspended' || creditCustomer.status === 'archived') {
          throw new Error('العميل موقوف ولا يسمح له بالبيع الآجل');
        }
      }
    }

    const newSaleId = this.state.sales.length ? Math.max(...this.state.sales.map((s) => s.id)) + 1 : 101;
    const activeShift = this.getActiveDrawerShift(params.store_id);
    const targetCustBefore = activeCustomerId
      ? updatedCustomers.find((c) => c.id === activeCustomerId && c.store_id === params.store_id)
      : undefined;
    const posCreditBefore = roundMoney(Math.max(0, targetCustBefore?.credit_balance || 0));
    const posCreditUsed = (activeCustomerId && params.remaining_amount > 0 && posCreditBefore > 0)
      ? roundMoney(Math.min(posCreditBefore, params.remaining_amount))
      : 0;
    const posRemainingAfterCredit = roundMoney(Math.max(0, params.remaining_amount - posCreditUsed));
    const posCreditAfter = roundMoney(Math.max(0, posCreditBefore - posCreditUsed));

    const sale: Sale = {
      id: newSaleId,
      store_id: params.store_id,
      customer_id: activeCustomerId,
      customer_name: customerName || undefined,
      total_amount: params.total_amount,
      discount_amount: discountAmount,
      paid_amount: params.paid_amount,
      initial_paid_amount: params.paid_amount,
      remaining_amount: posRemainingAfterCredit,
      payment_type: params.payment_type,
      ...(normalizedSplits ? { payment_splits: normalizedSplits } : {}),
      ...(posCreditUsed > 0 || posCreditBefore > 0 ? { credit_balance_before: posCreditBefore, credit_balance_used: posCreditUsed, credit_balance_after: posCreditAfter } : {}),
      created_at: formattedDate,
      operator_name: activeShift?.operator_name,
      shift_id: activeShift?.id,
    };

    let itemSeq = this.state.sale_items.length ? Math.max(...this.state.sale_items.map((i) => i.id)) + 1 : 1;
    const newSaleItems: SaleItem[] = params.items.map((it) => ({
      id: itemSeq++,
      sale_id: newSaleId,
      product_id: it.product_id,
      product_name: it.product_name,
      qty: it.qty,
      price: it.price,
      cost_price_at_sale: this.state.products.find((product) => product.id === it.product_id && product.store_id === params.store_id)?.cost_price ?? 0,
    }));

    // Deduct quantity from products
    const updatedProducts = this.state.products.map((p) => {
      const sold = params.items.find((it) => it.product_id === p.id && p.store_id === params.store_id);
      if (sold) return { ...p, quantity: p.quantity - sold.qty };
      return p;
    });

    // Update customer debt if remaining > 0 and customer is chosen or created
    let ledger = [...(this.state.customer_ledger || [])];
    const creditTxs = [...(this.state.customer_credit_transactions || [])];
    if (activeCustomerId) {
      const dueDate = new Date(now);
      const currentCustomer = updatedCustomers.find((c) => c.id === activeCustomerId && c.store_id === params.store_id);
      dueDate.setDate(dueDate.getDate() + (currentCustomer?.payment_term_days || 30));
      updatedCustomers = updatedCustomers.map((c) => {
        if (c.id === activeCustomerId && c.store_id === params.store_id) {
          return {
            ...c,
            total_debt: roundMoney(Math.max(0, c.total_debt + posRemainingAfterCredit)),
            credit_balance: posCreditUsed > 0 ? posCreditAfter : (c.credit_balance || 0),
            last_purchase_at: formattedDate,
            next_due_at: posRemainingAfterCredit > 0 ? dueDate.toISOString().slice(0, 10) : c.next_due_at,
          };
        }
        return c;
      });
      const nextLedgerId = () => ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1;
      ledger.unshift({
        id: nextLedgerId(),
        store_id: params.store_id, customer_id: activeCustomerId, date: formattedDate,
        reference: `INV-${newSaleId}`,
        description: params.remaining_amount > 0 ? 'فاتورة بيع آجلة' : 'فاتورة بيع نقدية',
        debit: params.total_amount, credit: 0, kind: 'invoice', source_id: newSaleId,
      });
      if (params.paid_amount > 0) {
        ledger.unshift({
          id: nextLedgerId(),
          store_id: params.store_id, customer_id: activeCustomerId, date: formattedDate,
          reference: `INV-${newSaleId}`, description: 'مدفوع عند البيع', debit: 0,
          credit: params.paid_amount, kind: 'payment', source_id: newSaleId,
        });
      }
      if (posCreditUsed > 0) {
        const tx = this.buildNextCreditTx(creditTxs, {
          store_id: params.store_id,
          customer_id: activeCustomerId,
          kind: 'invoice_credit_used',
          amount: posCreditUsed,
          created_at: formattedDate,
          sale_id: newSaleId,
          payment_id: null,
          return_id: null,
          balance_before: posCreditBefore,
          balance_after: posCreditAfter,
          source: `فاتورة بيع رقم INV-${newSaleId}`,
          idempotency_key: `INV-${newSaleId}:credit_use`,
          notes: 'استخدام تلقائي من الرصيد الدائن عند البيع الآجل',
        });
        if (tx) creditTxs.unshift(tx);
        ledger.unshift({
          id: nextLedgerId(),
          store_id: params.store_id, customer_id: activeCustomerId, date: formattedDate,
          reference: `INV-${newSaleId}`, description: 'خصم تلقائي من الرصيد الدائن', debit: 0,
          credit: posCreditUsed, kind: 'credit_used', source_id: newSaleId,
        });
      }
    }

    const nextState: DatabaseState = {
      ...this.state,
      sales: [sale, ...this.state.sales],
      sale_items: [...this.state.sale_items, ...newSaleItems],
      products: updatedProducts,
      customers: updatedCustomers,
      customer_ledger: ledger,
      customer_credit_transactions: creditTxs,
    };
    this.persist(nextState);
    return { sale, items: newSaleItems, customerCreated };
  }

  public getSales(store_id: number): Sale[] {
    return this.state.sales.filter((s) => s.store_id === store_id);
  }

  public getActiveSales(store_id: number): Sale[] {
    return this.state.sales.filter((s) => s.store_id === store_id && !s.is_archived);
  }

  public getArchivedSales(store_id: number): Sale[] {
    return this.state.sales.filter((s) => s.store_id === store_id && s.is_archived);
  }

  public archiveSale(store_id: number, saleId: number): void {
    const archivedAt = new Date().toISOString();
    this.persist({ ...this.state, sales: this.state.sales.map((sale) => sale.store_id === store_id && sale.id === saleId
      ? { ...sale, is_archived: true, archived_at: archivedAt }
      : sale) });
  }

  public restoreSale(store_id: number, saleId: number): void {
    this.persist({ ...this.state, sales: this.state.sales.map((sale) => sale.store_id === store_id && sale.id === saleId
      ? { ...sale, is_archived: false, archived_at: undefined }
      : sale) });
  }

  public getArchivedProducts(store_id: number): Product[] {
    return this.state.products.filter((product) => product.store_id === store_id && product.is_active === 0);
  }

  public restoreProduct(store_id: number, productId: number): void {
    this.updateProduct(store_id, productId, { is_active: 1 });
  }

  public getArchivedCustomers(store_id: number): Customer[] {
    return this.state.customers.filter((customer) => customer.store_id === store_id && (customer.status === 'archived' || customer.status === 'suspended'));
  }

  public restoreCustomer(store_id: number, customerId: number): void {
    this.updateCustomer(store_id, customerId, { status: 'active' });
  }

  public getSaleById(store_id: number, saleId: number): Sale | null {
    return this.state.sales.find((s) => s.store_id === store_id && s.id === saleId) || null;
  }

  public getSaleItems(sale_id: number): SaleItem[] {
    return this.state.sale_items.filter((si) => si.sale_id === sale_id);
  }

  public getCustomerSales(store_id: number, customer_id: number): Sale[] {
    return this.state.sales.filter((s) => s.store_id === store_id && s.customer_id === customer_id);
  }

  // --- Returns operations ---
  public returnFromInvoice(params: {
    store_id: number;
    sale_id: number;
    customer_id: number | null;
    product_id: number;
    qty: number;
    amount?: number;
    refund_method?: ReturnRefundMethod;
    condition?: ReturnProductCondition;
    notes?: string;
  }) {
    this.assertStoreWritable(params.store_id);
    if (!Number.isFinite(params.qty) || params.qty <= 0) throw new Error('كمية المرتجع غير صالحة');
    const sale = this.state.sales.find((item) => item.id === params.sale_id && item.store_id === params.store_id);
    if (!sale) throw new Error('الفاتورة غير موجودة في هذا المتجر');
    if ((sale.customer_id ?? null) !== params.customer_id) throw new Error('العميل المحدد لا يطابق العميل المسجل في الفاتورة');
    const soldItems = this.state.sale_items.filter(i => i.sale_id === params.sale_id && i.product_id === params.product_id);
    if (!soldItems.length) throw new Error('الصنف غير موجود في الفاتورة المحددة');
    const targetProduct = this.state.products.find((product) => product.id === params.product_id && product.store_id === params.store_id);
    if (!targetProduct) throw new Error('الصنف لا يتبع هذا المتجر');
    const soldQty = soldItems.reduce((sum, item) => sum + item.qty, 0);
    const lineGross = soldItems.reduce((sum, item) => sum + item.qty * item.price, 0);
    const invoiceGross = this.state.sale_items.filter((item) => item.sale_id === params.sale_id).reduce((sum, item) => sum + item.qty * item.price, 0);
    if (!(invoiceGross > 0) || !Number.isFinite(sale.total_amount) || sale.total_amount < 0) throw new Error('تعذر حساب قيمة المرتجع من بيانات الفاتورة');
    const priorReturns = this.state.returns.filter(r => r.store_id === params.store_id && r.type === 'invoice' && r.sale_id === params.sale_id && r.product_id === params.product_id);
    const alreadyReturned = priorReturns.reduce((sum, item) => sum + item.qty, 0);
    if (params.qty > soldQty - alreadyReturned + 1e-9) throw new Error(`الكمية المتاحة للإرجاع هي ${Math.max(0, soldQty - alreadyReturned)}`);
    const lineNet = lineGross * (sale.total_amount / invoiceGross);
    const alreadyRefunded = priorReturns.reduce((sum, item) => sum + item.amount, 0);
    if (alreadyRefunded > lineNet + 0.01) throw new Error('قيمة المرتجعات السابقة تتجاوز صافي هذا الصنف؛ راجع الفاتورة قبل المتابعة');
    const remainingQty = Math.max(0, soldQty - alreadyReturned);
    const remainingLineNet = Math.max(0, lineNet - alreadyRefunded);
    const amount = params.qty >= remainingQty - 1e-9
      ? Math.round(remainingLineNet * 100) / 100
      : Math.round((lineNet * params.qty / soldQty) * 100) / 100;

    // Preserve historical unit cost captured at the moment of sale
    const totalLineHistoricalCost = soldItems.reduce((sum, item) => {
      const unitCost = typeof item.cost_price_at_sale === 'number' && Number.isFinite(item.cost_price_at_sale)
        ? item.cost_price_at_sale
        : targetProduct.cost_price;
      return sum + unitCost * item.qty;
    }, 0);
    const costAtReturn = soldQty > 0 ? roundMoney(totalLineHistoricalCost / soldQty) : roundMoney(targetProduct.cost_price);

    const condition: ReturnProductCondition = params.condition === 'damaged' ? 'damaged' : 'resellable';
    const cleanNotes = params.notes?.trim() ? params.notes.trim().slice(0, 300) : undefined;
    const activeShift = this.getActiveDrawerShift(params.store_id);
    const newId = this.state.returns.length ? Math.max(...this.state.returns.map((r) => r.id)) + 1 : 1;
    const now = new Date();
    const dateStr = `${now.toISOString().split('T')[0]} ${now.toTimeString().split(' ')[0]}`;

    // Resolve customer before calculating settlement so invalid requests fail cleanly before mutation
    let updatedCustomers = [...this.state.customers];
    const customer = params.customer_id
      ? updatedCustomers.find((item) => item.id === params.customer_id && item.store_id === params.store_id)
      : undefined;
    if (params.customer_id && !customer) throw new Error('العميل المسجل في الفاتورة غير موجود');

    if (params.refund_method === 'تخفيض دين' && !customer) {
      throw new Error('لا يمكن اختيار تخفيض الدين لفاتورة غير مرتبطة بعميل');
    }
    if (params.refund_method === 'رصيد عميل' && !customer) {
      throw new Error('لا يمكن إضافة رصيد عميل لفاتورة غير مرتبطة بعميل');
    }

    const creditTxs = [...(this.state.customer_credit_transactions || [])];
    const originalCreditUsed = roundMoney(Math.max(0, sale.credit_balance_used || 0));
    const alreadyRestoredCredit = creditTxs
      .filter((tx) => tx.store_id === params.store_id && tx.sale_id === sale.id && (tx.kind === 'return_credit_restored' || tx.kind === 'sale_cancel_credit_restored'))
      .reduce((sum, tx) => sum + (tx.amount || 0), 0);
    const unrestoredCredit = roundMoney(Math.max(0, originalCreditUsed - alreadyRestoredCredit));

    let debtCreditAmount = 0;
    let invoiceRemainingReduction = 0;
    let creditRestoredAmount = 0;
    let cashRefundAmount = 0;
    let networkRefundAmount = 0;
    let bankRefundAmount = 0;
    let customerCreditAdded = 0;
    let resolvedRefundMethod: ReturnRefundMethod;

    if (params.refund_method === 'تخفيض دين' && customer) {
      resolvedRefundMethod = 'تخفيض دين';
      debtCreditAmount = roundMoney(Math.min(amount, Math.max(0, customer.total_debt)));
      invoiceRemainingReduction = roundMoney(Math.min(debtCreditAmount, Math.max(0, sale.remaining_amount)));
      const afterDebt = roundMoney(Math.max(0, amount - debtCreditAmount));
      customerCreditAdded = afterDebt;
    } else {
      // For all other modes, settle unpaid debt on THIS invoice first, then restore credit used on THIS invoice.
      debtCreditAmount = customer
        ? roundMoney(Math.min(amount, Math.max(0, sale.remaining_amount), Math.max(0, customer.total_debt)))
        : 0;
      invoiceRemainingReduction = debtCreditAmount;
      const afterDebtCredit = roundMoney(Math.max(0, amount - debtCreditAmount));
      creditRestoredAmount = customer
        ? roundMoney(Math.min(afterDebtCredit, unrestoredCredit))
        : 0;
      const refundPool = roundMoney(Math.max(0, afterDebtCredit - creditRestoredAmount));

      if (params.refund_method === 'رصيد عميل' && customer) {
        resolvedRefundMethod = 'رصيد عميل';
        customerCreditAdded = refundPool;
      } else if (params.refund_method === 'شبكة') {
        resolvedRefundMethod = 'شبكة';
        networkRefundAmount = refundPool;
      } else if (params.refund_method === 'تحويل بنكي') {
        resolvedRefundMethod = 'تحويل بنكي';
        bankRefundAmount = refundPool;
      } else if (params.refund_method === 'نقداً') {
        resolvedRefundMethod = 'نقداً';
        cashRefundAmount = refundPool;
      } else if (isNetworkPaymentMethod(sale.payment_type)) {
        resolvedRefundMethod = refundPool > 0 ? 'شبكة' : (debtCreditAmount > 0 ? 'تخفيض دين' : 'رصيد عميل');
        networkRefundAmount = refundPool;
      } else if (isBankTransferMethod(sale.payment_type)) {
        resolvedRefundMethod = refundPool > 0 ? 'تحويل بنكي' : (debtCreditAmount > 0 ? 'تخفيض دين' : 'رصيد عميل');
        bankRefundAmount = refundPool;
      } else if (sale.payment_type === 'دفع مختلط' && sale.payment_splits?.length) {
        // Auto-split refund safely so cash returned never exceeds cash originally collected on this invoice.
        const saleSplit = resolveSalePaymentBreakdown({
          total_amount: sale.total_amount,
          paid_amount: sale.paid_amount,
          remaining_amount: sale.remaining_amount,
          payment_type: sale.payment_type,
          payment_splits: sale.payment_splits,
        });
        const salePriorReturns = this.state.returns.filter((r) => r.store_id === params.store_id && r.type === 'invoice' && r.sale_id === sale.id);
        const priorCashRefunded = salePriorReturns.reduce((s, r) => s + resolveReturnSettlementBreakdown(r, sale).cashRefund, 0);
        const priorNetRefunded = salePriorReturns.reduce((s, r) => s + resolveReturnSettlementBreakdown(r, sale).networkRefund, 0);
        const priorBankRefunded = salePriorReturns.reduce((s, r) => s + resolveReturnSettlementBreakdown(r, sale).bankRefund, 0);
        let left = refundPool;
        const cashRoom = roundMoney(Math.max(0, saleSplit.cashPaid - priorCashRefunded));
        cashRefundAmount = roundMoney(Math.min(left, cashRoom));
        left = roundMoney(Math.max(0, left - cashRefundAmount));
        const netRoom = roundMoney(Math.max(0, saleSplit.networkPaid - priorNetRefunded));
        networkRefundAmount = roundMoney(Math.min(left, netRoom));
        left = roundMoney(Math.max(0, left - networkRefundAmount));
        const bankRoom = roundMoney(Math.max(0, saleSplit.bankPaid - priorBankRefunded));
        bankRefundAmount = roundMoney(Math.min(left, bankRoom));
        left = roundMoney(Math.max(0, left - bankRefundAmount));
        if (left > 0) cashRefundAmount = roundMoney(cashRefundAmount + left);
        resolvedRefundMethod = cashRefundAmount >= networkRefundAmount && cashRefundAmount >= bankRefundAmount && cashRefundAmount > 0
          ? 'نقداً'
          : networkRefundAmount >= bankRefundAmount && networkRefundAmount > 0
            ? 'شبكة'
            : bankRefundAmount > 0
              ? 'تحويل بنكي'
              : (debtCreditAmount > 0 ? 'تخفيض دين' : 'رصيد عميل');
      } else {
        resolvedRefundMethod = refundPool > 0 ? 'نقداً' : (debtCreditAmount > 0 ? 'تخفيض دين' : 'رصيد عميل');
        cashRefundAmount = refundPool;
      }
    }

    const returnRecord: ReturnItem = {
      id: newId,
      store_id: params.store_id,
      sale_id: params.sale_id,
      customer_id: params.customer_id,
      product_id: params.product_id,
      qty: params.qty,
      amount,
      cash_refund_amount: cashRefundAmount,
      network_refund_amount: networkRefundAmount,
      bank_refund_amount: bankRefundAmount,
      debt_credit_amount: debtCreditAmount,
      credit_balance_restored: creditRestoredAmount,
      customer_credit_added: customerCreditAdded,
      refund_method: resolvedRefundMethod,
      condition,
      cost_at_return: costAtReturn,
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      type: 'invoice',
      created_at: dateStr,
      operator_name: activeShift?.operator_name,
      shift_id: activeShift?.id,
    };

    // Restore product stock ONLY when the returned item is resellable (never return damaged stock as sellable!).
    const updatedProducts = condition === 'resellable'
      ? this.state.products.map((p) => {
          if (p.id === params.product_id && p.store_id === params.store_id) {
            return { ...p, quantity: p.quantity + params.qty };
          }
          return p;
        })
      : this.state.products;

    const totalCreditToAdd = roundMoney(creditRestoredAmount + customerCreditAdded);
    if (customer && (debtCreditAmount > 0 || totalCreditToAdd > 0)) {
      const custCreditBefore = roundMoney(Math.max(0, customer.credit_balance || 0));
      const custCreditMid = roundMoney(custCreditBefore + creditRestoredAmount);
      const custCreditAfter = roundMoney(custCreditMid + customerCreditAdded);
      updatedCustomers = updatedCustomers.map((c) => {
        if (c.id === params.customer_id && c.store_id === params.store_id) {
          return {
            ...c,
            total_debt: roundMoney(Math.max(0, c.total_debt - debtCreditAmount)),
            credit_balance: custCreditAfter,
          };
        }
        return c;
      });
      if (creditRestoredAmount > 0) {
        const tx = this.buildNextCreditTx(creditTxs, {
          store_id: params.store_id,
          customer_id: customer.id,
          kind: 'return_credit_restored',
          amount: creditRestoredAmount,
          created_at: dateStr,
          sale_id: sale.id,
          payment_id: null,
          return_id: returnRecord.id,
          balance_before: custCreditBefore,
          balance_after: custCreditMid,
          source: `مرتجع فاتورة رقم INV-${sale.id}`,
          idempotency_key: `RET-${returnRecord.id}:credit_restore`,
          notes: 'إعادة مبلغ مستخدم من الرصيد الدائن بسبب المرتجع',
        });
        if (tx) creditTxs.unshift(tx);
      }
      if (customerCreditAdded > 0) {
        const tx = this.buildNextCreditTx(creditTxs, {
          store_id: params.store_id,
          customer_id: customer.id,
          kind: 'return_credit_added',
          amount: customerCreditAdded,
          created_at: dateStr,
          sale_id: sale.id,
          payment_id: null,
          return_id: returnRecord.id,
          balance_before: custCreditMid,
          balance_after: custCreditAfter,
          source: `مرتجع فاتورة رقم INV-${sale.id}`,
          idempotency_key: `RET-${returnRecord.id}:credit_added`,
          notes: cleanNotes || 'إضافة رصيد دائن للعميل من مرتجع فاتورة',
        });
        if (tx) creditTxs.unshift(tx);
      }
    }

    const ledger = [...(this.state.customer_ledger || [])];
    const nextLedgerId = () => ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1;
    if (params.customer_id && debtCreditAmount > 0) ledger.unshift({ id: nextLedgerId(),
      store_id: params.store_id, customer_id: params.customer_id, date: dateStr, reference: `RET-${returnRecord.id}`,
      description: condition === 'damaged' ? 'مرتجع فاتورة (تالف)' : 'مرتجع من فاتورة', debit: 0, credit: debtCreditAmount, kind: 'return', source_id: returnRecord.id });
    if (params.customer_id && creditRestoredAmount > 0) ledger.unshift({ id: nextLedgerId(),
      store_id: params.store_id, customer_id: params.customer_id, date: dateStr, reference: `RET-${returnRecord.id}`,
      description: 'إعادة رصيد دائن من مرتجع فاتورة', debit: 0, credit: creditRestoredAmount, kind: 'credit_restored', source_id: returnRecord.id });
    if (params.customer_id && customerCreditAdded > 0) ledger.unshift({ id: nextLedgerId(),
      store_id: params.store_id, customer_id: params.customer_id, date: dateStr, reference: `RET-${returnRecord.id}`,
      description: 'إضافة رصيد عميل من مرتجع فاتورة', debit: 0, credit: customerCreditAdded, kind: 'credit_added', source_id: returnRecord.id });
    const updatedSales = this.state.sales.map((item) => item.id === sale.id
      ? { ...item, remaining_amount: roundMoney(Math.max(0, item.remaining_amount - invoiceRemainingReduction)) }
      : item);
    this.persist({
      ...this.state,
      sales: updatedSales,
      returns: [returnRecord, ...this.state.returns],
      products: updatedProducts,
      customers: updatedCustomers,
      customer_ledger: ledger,
      customer_credit_transactions: creditTxs,
    });
    return returnRecord;
  }

  public creditReturn(params: {
    store_id: number;
    customer_id: number;
    product_id: number;
    amount: number;
    qty?: number;
  }) {
    this.assertStoreWritable(params.store_id);
    if (!Number.isFinite(params.amount) || params.amount <= 0) throw new Error('أدخل مبلغاً موجباً وصحيحاً للمرتجع الدائن');
    if (params.qty !== undefined && (!Number.isFinite(params.qty) || params.qty <= 0)) throw new Error('كمية المرتجع غير صالحة');
    const customer = this.state.customers.find((item) => item.id === params.customer_id && item.store_id === params.store_id);
    if (!customer) throw new Error('العميل غير موجود في هذا المتجر');
    if (!this.state.products.some((product) => product.id === params.product_id && product.store_id === params.store_id)) throw new Error('الصنف لا يتبع هذا المتجر');
    if (params.amount > customer.total_debt + 0.01) throw new Error(`قيمة المرتجع أكبر من دين العميل الحالي (${customer.total_debt})`);
    const newId = this.state.returns.length ? Math.max(...this.state.returns.map((r) => r.id)) + 1 : 1;
    const activeShift = this.getActiveDrawerShift(params.store_id);
    const now = new Date();
    const dateStr = `${now.toISOString().split('T')[0]} ${now.toTimeString().split(' ')[0]}`;

    const cleanAmount = roundMoney(params.amount);
    const returnRecord: ReturnItem = {
      id: newId,
      store_id: params.store_id,
      sale_id: null,
      customer_id: params.customer_id,
      product_id: params.product_id,
      qty: params.qty || 1,
      amount: cleanAmount,
      cash_refund_amount: 0,
      debt_credit_amount: cleanAmount,
      type: 'credit',
      created_at: dateStr,
      operator_name: activeShift?.operator_name,
      shift_id: activeShift?.id,
    };

    // Deduct from customer's debt
    const updatedCustomers = this.state.customers.map((c) => {
      if (c.id === params.customer_id && c.store_id === params.store_id) {
        return { ...c, total_debt: roundMoney(Math.max(0, c.total_debt - cleanAmount)) };
      }
      return c;
    });

    const ledger = [...(this.state.customer_ledger || [])];
    ledger.unshift({ id: ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1,
      store_id: params.store_id, customer_id: params.customer_id, date: dateStr, reference: `RET-${returnRecord.id}`,
      description: 'مرتجع معتمد', debit: 0, credit: cleanAmount, kind: 'return', source_id: returnRecord.id });
    this.persist({
      ...this.state,
      returns: [returnRecord, ...this.state.returns],
      customers: updatedCustomers,
      customer_ledger: ledger,
    });
    return returnRecord;
  }

  public getReturns(store_id: number): ReturnItem[] {
    return this.state.returns.filter((r) => r.store_id === store_id);
  }

  /** Unified profit report shared by Dashboard, Reports, and Shift Closing. */
  public getProfitReport(store_id: number, fromDate?: string, toDate?: string): UnifiedProfitReport {
    const inDateRange = (value: string) => {
      const day = value.slice(0, 10);
      if (fromDate && day < fromDate) return false;
      if (toDate && day > toDate) return false;
      return true;
    };
    const sales = this.getSales(store_id).filter((s) => inDateRange(s.created_at));
    const returns = this.getReturns(store_id).filter((r) => inDateRange(r.created_at));
    const expenses = this.getExpenses(store_id).filter((e) => {
      const day = (e.date || e.created_at || '').slice(0, 10);
      if (fromDate && day < fromDate) return false;
      if (toDate && day > toDate) return false;
      return true;
    });
    const relevantSaleIds = new Set<number>([
      ...sales.map((s) => s.id),
      ...returns.map((r) => r.sale_id).filter((id): id is number => id !== null),
    ]);
    const saleItems = this.state.sale_items.filter((item) => relevantSaleIds.has(item.sale_id));
    const products = this.state.products.filter((p) => p.store_id === store_id);
    return calculateUnifiedProfitReport({ sales, saleItems, returns, expenses, products });
  }

  // --- Dashboard Statistics (Enforcing WHERE store_id = ?) ---
  public getDashboardStats(store_id: number) {
    const today = new Date().toISOString().split('T')[0];
    const profit = this.getProfitReport(store_id, today, today);
    const customers = this.getCustomers(store_id);
    const totalDebt = roundMoney(customers.reduce((acc, c) => acc + c.total_debt, 0));

    return {
      todaySalesTotal: profit.netSalesRevenue,
      grossSalesTotal: profit.grossSalesRevenue,
      todayReturnsTotal: profit.returnsRevenue,
      todayExpensesTotal: profit.operatingExpenses,
      totalDebt,
      invoiceCount: profit.invoiceCount,
      grossProfit: profit.grossProfit,
      netProfit: profit.netProfit,
      legacyEstimatedCostItemsCount: profit.legacyEstimatedCostItemsCount,
    };
  }

  // --- Owner panel operations ---
  public getAllStores(): User[] {
    return this.state.users;
  }

  public getOwnerStats() {
    const now = Date.now();
    let trialCount = 0;
    let paidCount = 0;

    this.state.users.forEach((u) => {
      const diffDays = Math.ceil((u.subscription_end - now) / (1000 * 60 * 60 * 24));
      if (diffDays <= 60 && diffDays > 0) {
        trialCount++;
      } else if (diffDays > 60) {
        paidCount++;
      }
    });

    return { trialCount, paidCount, totalStores: this.state.users.length };
  }

  public activateStore(storeId: number, durationDays: number, price?: number) {
    const now = Date.now();
    const updatedUsers = this.state.users.map((u) => {
      if (u.id === storeId) {
        const baseTime = u.subscription_end > now ? u.subscription_end : now;
        return {
          ...u,
          status: 'active' as const,
          subscription_start: u.subscription_end <= now ? now : (u.subscription_start ?? now),
          subscription_end: baseTime + durationDays * 24 * 60 * 60 * 1000,
          suspension_reason: null,
          subscription_price: price !== undefined ? price : u.subscription_price,
        };
      }
      return u;
    });
    this.persist({ ...this.state, users: updatedUsers });
  }

  /**
   * Manual edit of store subscription duration (days or timestamp) and price
   */
  public updateStoreSubscriptionManual(
    storeId: number,
    options: {
      daysToAdd?: number;
      exactDaysRemaining?: number;
      exactTimestamp?: number;
      price?: number;
      status?: 'active' | 'suspended';
    }
  ) {
    const now = Date.now();
    const updatedUsers = this.state.users.map((u) => {
      if (u.id === storeId) {
        let newEnd = u.subscription_end;
        let newStart = u.subscription_start ?? now;

        if (options.exactTimestamp !== undefined) {
          newEnd = options.exactTimestamp;
        } else if (options.exactDaysRemaining !== undefined) {
          newStart = now;
          newEnd = now + options.exactDaysRemaining * 24 * 60 * 60 * 1000;
        } else if (options.daysToAdd !== undefined) {
          const baseTime = u.subscription_end > now ? u.subscription_end : now;
          if (u.subscription_end <= now) newStart = now;
          newEnd = baseTime + options.daysToAdd * 24 * 60 * 60 * 1000;
        }

        const newStatus = options.status || (newEnd > now ? 'active' : u.status);

        return {
          ...u,
          subscription_start: newStart,
          subscription_end: newEnd,
          subscription_price: options.price !== undefined ? options.price : u.subscription_price,
          status: newStatus,
          suspension_reason: newStatus === 'active' ? null : u.suspension_reason,
        };
      }
      return u;
    });
    this.persist({ ...this.state, users: updatedUsers });
  }

  public suspendStore(storeId: number, reason: string) {
    const updatedUsers = this.state.users.map((u) => {
      if (u.id === storeId) {
        return {
          ...u,
          status: 'suspended' as const,
          suspension_reason: reason,
        };
      }
      return u;
    });
    this.persist({ ...this.state, users: updatedUsers });
  }

  public unsuspendStore(storeId: number) {
    const updatedUsers = this.state.users.map((u) => {
      if (u.id === storeId) {
        return {
          ...u,
          status: 'active' as const,
          suspension_reason: null,
        };
      }
      return u;
    });
    this.persist({ ...this.state, users: updatedUsers });
  }

  private emitNotificationsChanged(storeId?: number) {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('bagalati:notifications-changed', { detail: { storeId } }));
    }
  }

  // --- Private per-store notifications (strictly isolated by store_id) ---
  public sendStoreNotification(
    storeId: number,
    params: {
      title: string;
      message: string;
      kind?: StoreNotification['kind'];
      sender?: string;
      cloudStoreId?: string | null;
      cloudId?: string | null;
      createdAt?: string;
      readAt?: string | null;
    },
  ): StoreNotification {
    const title = params.title.trim();
    const message = params.message.trim();
    if (!title || !message) throw new Error('عنوان الرسالة ونصها مطلوبان');
    const existing = this.state.store_notifications || [];
    const id = existing.length ? Math.max(...existing.map((n) => n.id)) + 1 : 1;
    const note: StoreNotification = {
      id,
      store_id: storeId,
      cloud_id: params.cloudId ?? null,
      cloud_store_id: params.cloudStoreId ?? null,
      title,
      message,
      kind: params.kind || 'message',
      sender: params.sender || 'مالك التطبيق',
      created_at: params.createdAt || new Date().toISOString(),
      read_at: params.readAt ?? null,
    };
    this.persist({ ...this.state, store_notifications: [note, ...existing] });
    this.emitNotificationsChanged(storeId);
    return note;
  }

  public sendBroadcastNotification(params: {
    title: string;
    message: string;
    kind?: StoreNotification['kind'];
    sender?: string;
  }): number {
    const title = params.title.trim();
    const message = params.message.trim();
    if (!title || !message) throw new Error('عنوان الرسالة ونصها مطلوبان');
    const stores = this.state.users || [];
    if (!stores.length) throw new Error('لا توجد متاجر مسجلة لإرسال الرسالة الجماعية إليها حالياً');
    const existing = this.state.store_notifications || [];
    let nextId = existing.length ? Math.max(...existing.map((n) => n.id)) + 1 : 1;
    const createdAt = new Date().toISOString();
    const createdNotes: StoreNotification[] = stores.map((store) => ({
      id: nextId++,
      store_id: store.id,
      cloud_id: null,
      cloud_store_id: null,
      title,
      message,
      kind: params.kind || 'message',
      sender: params.sender?.trim() || 'إدارة بقالتي برو',
      created_at: createdAt,
      read_at: null,
    }));
    this.persist({ ...this.state, store_notifications: [...createdNotes, ...existing] });
    this.emitNotificationsChanged();
    return createdNotes.length;
  }

  public upsertCloudNotifications(
    storeId: number,
    cloudNotes: Array<{
      cloud_id: string;
      cloud_store_id?: string | null;
      title: string;
      message: string;
      kind: StoreNotification['kind'];
      sender?: string;
      created_at: string;
      read_at?: string | null;
    }>,
  ): StoreNotification[] {
    const current = [...(this.state.store_notifications || [])];
    let nextId = current.length ? Math.max(...current.map((n) => n.id)) + 1 : 1;
    let changed = false;

    for (const remote of cloudNotes) {
      const idx = current.findIndex(
        (local) =>
          local.store_id === storeId &&
          ((remote.cloud_id && local.cloud_id === remote.cloud_id) ||
            (local.created_at === remote.created_at && local.title === remote.title && local.message === remote.message)),
      );
      if (idx >= 0) {
        const existing = current[idx];
        const mergedReadAt = existing.read_at || remote.read_at || null;
        if (
          existing.cloud_id !== remote.cloud_id ||
          existing.read_at !== mergedReadAt ||
          existing.title !== remote.title ||
          existing.message !== remote.message
        ) {
          current[idx] = {
            ...existing,
            cloud_id: remote.cloud_id,
            cloud_store_id: remote.cloud_store_id ?? existing.cloud_store_id ?? null,
            title: remote.title,
            message: remote.message,
            kind: remote.kind || existing.kind,
            sender: remote.sender || existing.sender,
            read_at: mergedReadAt,
          };
          changed = true;
        }
      } else {
        current.unshift({
          id: nextId++,
          store_id: storeId,
          cloud_id: remote.cloud_id,
          cloud_store_id: remote.cloud_store_id ?? null,
          title: remote.title,
          message: remote.message,
          kind: remote.kind || 'message',
          sender: remote.sender || 'إدارة التطبيق',
          created_at: remote.created_at,
          read_at: remote.read_at ?? null,
        });
        changed = true;
      }
    }

    if (changed) {
      this.persist({ ...this.state, store_notifications: current });
      this.emitNotificationsChanged(storeId);
    }
    return this.getStoreNotifications(storeId);
  }

  public getStoreNotifications(storeId: number): StoreNotification[] {
    return (this.state.store_notifications || [])
      .filter((n) => n.store_id === storeId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
  }

  public markStoreNotificationRead(storeId: number, notificationId: number): StoreNotification | undefined {
    const now = new Date().toISOString();
    let updatedNote: StoreNotification | undefined;
    const updated = (this.state.store_notifications || []).map((n) => {
      if (n.store_id === storeId && n.id === notificationId) {
        updatedNote = n.read_at ? n : { ...n, read_at: now };
        return updatedNote;
      }
      return n;
    });
    this.persist({ ...this.state, store_notifications: updated });
    this.emitNotificationsChanged(storeId);
    return updatedNote;
  }

  public markAllStoreNotificationsRead(storeId: number): StoreNotification[] {
    const now = new Date().toISOString();
    let changed = false;
    const updated = (this.state.store_notifications || []).map((n) => {
      if (n.store_id === storeId && !n.read_at) {
        changed = true;
        return { ...n, read_at: now };
      }
      return n;
    });
    if (changed) {
      this.persist({ ...this.state, store_notifications: updated });
      this.emitNotificationsChanged(storeId);
    }
    return this.getStoreNotifications(storeId);
  }

  // ==========================================
  // دوال باقات الاشتراكات (إنشاء وإدارة وتعديل من قبل المالك)
  // ==========================================
  public getSubscriptionPackages(includeInactive = false): SubscriptionPackage[] {
    const packages = this.state.subscription_packages || INITIAL_PACKAGES;
    return includeInactive ? packages : packages.filter((p) => p.is_active === 1);
  }

  public insertSubscriptionPackage(data: Omit<SubscriptionPackage, 'id'>): SubscriptionPackage {
    const packages = this.state.subscription_packages || INITIAL_PACKAGES;
    const newId = packages.length ? Math.max(...packages.map((p) => p.id)) + 1 : 1;
    const newPkg: SubscriptionPackage = { ...data, id: newId };
    const updated = [...packages, newPkg];
    this.persist({ ...this.state, subscription_packages: updated });
    return newPkg;
  }

  public updateSubscriptionPackage(id: number, updates: Partial<SubscriptionPackage>) {
    const packages = this.state.subscription_packages || INITIAL_PACKAGES;
    const updated = packages.map((p) => (p.id === id ? { ...p, ...updates } : p));
    this.persist({ ...this.state, subscription_packages: updated });
  }

  public deleteSubscriptionPackage(id: number) {
    // Soft delete package
    this.updateSubscriptionPackage(id, { is_active: 0 });
  }

  // ==========================================
  // تعليق واسترجاع الفواتير (Parked Sales)
  // ==========================================
  public getParkedSales(store_id: number): ParkedSale[] {
    const list = this.state.parked_sales || [];
    return list.filter((p) => p.store_id === store_id);
  }

  public parkSale(sale: ParkedSale) {
    const current = this.state.parked_sales || [];
    const updated = [sale, ...current];
    this.persist({ ...this.state, parked_sales: updated });
  }

  public removeParkedSale(id: string) {
    const current = this.state.parked_sales || [];
    const updated = current.filter((p) => p.id !== id);
    this.persist({ ...this.state, parked_sales: updated });
  }

  // ==========================================
  // إدارة العملاء وسقف الائتمان
  // ==========================================
  public updateCustomer(store_id: number, customerId: number, updates: Partial<Customer>) {
    const existing = this.getCustomerById(store_id, customerId);
    if (!existing) return;

    const cleanName = updates.name !== undefined ? updates.name.trim() : existing.name;
    const cleanPhone = updates.phone !== undefined ? updates.phone.trim() : existing.phone;
    if (!cleanName) throw new Error('اسم العميل مطلوب');
    if (cleanPhone && this.state.customers.some((c) => c.store_id === store_id && c.id !== customerId && c.phone.trim() === cleanPhone)) {
      throw new Error('يوجد عميل آخر مسجل بنفس رقم الهاتف');
    }

    const nextCategory = updates.category !== undefined ? updates.category : existing.category;
    let nextStatus = updates.status !== undefined ? updates.status : existing.status;
    if (updates.category === 'موقوف' && updates.status === undefined) {
      nextStatus = 'suspended';
    } else if (updates.category !== undefined && updates.category !== 'موقوف' && existing.category === 'موقوف' && updates.status === undefined) {
      nextStatus = 'active';
    }

    let nextDebt = updates.total_debt !== undefined ? Math.max(0, Number(updates.total_debt) || 0) : existing.total_debt;
    let nextOpening = existing.opening_balance || 0;
    const ledger = [...(this.state.customer_ledger || [])];

    if (updates.opening_balance !== undefined && Number(updates.opening_balance) !== (existing.opening_balance || 0)) {
      const targetOpening = Math.max(0, Number(updates.opening_balance) || 0);
      const delta = targetOpening - (existing.opening_balance || 0);
      nextOpening = targetOpening;
      if (updates.total_debt === undefined) {
        nextDebt = Math.max(0, existing.total_debt + delta);
      }
      if (delta !== 0) {
        ledger.unshift({
          id: ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1,
          store_id,
          customer_id: customerId,
          date: new Date().toISOString(),
          reference: `ADJ-${Date.now()}`,
          description: 'تعديل المديونية السابقة / الرصيد الافتتاحي',
          debit: delta > 0 ? delta : 0,
          credit: delta < 0 ? Math.abs(delta) : 0,
          kind: 'adjustment',
          source_id: customerId,
        });
      }
    } else if (updates.total_debt !== undefined && nextDebt !== existing.total_debt) {
      const delta = nextDebt - existing.total_debt;
      ledger.unshift({
        id: ledger.length ? Math.max(...ledger.map((e) => e.id)) + 1 : 1,
        store_id,
        customer_id: customerId,
        date: new Date().toISOString(),
        reference: `ADJ-${Date.now()}`,
        description: 'تعديل رصيد العميل',
        debit: delta > 0 ? delta : 0,
        credit: delta < 0 ? Math.abs(delta) : 0,
        kind: 'adjustment',
        source_id: customerId,
      });
    }

    const updated = this.state.customers.map((c) => {
      if (c.id === customerId && c.store_id === store_id) {
        return {
          ...c,
          ...updates,
          name: cleanName,
          phone: cleanPhone,
          category: nextCategory,
          status: nextStatus,
          opening_balance: nextOpening,
          total_debt: nextDebt,
        };
      }
      return c;
    });
    const sales = updates.name !== undefined
      ? this.state.sales.map((s) => s.store_id === store_id && s.customer_id === customerId ? { ...s, customer_name: cleanName } : s)
      : this.state.sales;
    this.persist({ ...this.state, customers: updated, sales, customer_ledger: ledger });
  }

  public releaseSuspendedCustomer(store_id: number, customerId: number) {
    const existing = this.getCustomerById(store_id, customerId);
    if (!existing) throw new Error('العميل غير موجود');
    this.updateCustomer(store_id, customerId, {
      status: 'active',
      category: existing.category === 'موقوف' ? 'منتظم' : existing.category,
    });
  }

  public setCustomerCreditOverride(store_id: number, customerId: number, allow: boolean) {
    const existing = this.getCustomerById(store_id, customerId);
    if (!existing) throw new Error('العميل غير موجود');
    this.updateCustomer(store_id, customerId, { allow_credit_override: allow });
  }

  // --- Offline Share Outbox Queue ---
  public getShareOutbox(store_id: number): ShareOutboxItem[] {
    return (this.state.share_outbox || [])
      .filter((item) => item.store_id === store_id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  public enqueueShareOutbox(store_id: number, item: Omit<ShareOutboxItem, 'id' | 'store_id' | 'created_at'>): ShareOutboxItem {
    const outbox = this.state.share_outbox || [];
    const entry: ShareOutboxItem = {
      ...item,
      id: `OUTBOX-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      store_id,
      created_at: new Date().toISOString(),
    };
    this.persist({ ...this.state, share_outbox: [entry, ...outbox] });
    return entry;
  }

  public updateShareOutboxStatus(store_id: number, id: string, status: ShareOutboxItem['status'], errorMessage?: string): void {
    const now = new Date().toISOString();
    const outbox = (this.state.share_outbox || []).map((entry) => {
      if (entry.store_id !== store_id || entry.id !== id) return entry;
      return {
        ...entry,
        status,
        last_attempt_at: now,
        sent_at: status === 'sent' ? now : entry.sent_at,
        error_message: status === 'sent' ? undefined : (errorMessage ?? entry.error_message),
      };
    });
    this.persist({ ...this.state, share_outbox: outbox });
  }

  public removeShareOutboxItem(store_id: number, id: string): void {
    const outbox = (this.state.share_outbox || []).filter((entry) => !(entry.store_id === store_id && entry.id === id));
    this.persist({ ...this.state, share_outbox: outbox });
  }

  // ==========================================
  // وردية الدرج والتقارير حسب المستخدم
  // ==========================================
  public openDrawerShift(storeId: number, operatorName: string, openingAmount: number): DrawerShift {
    this.assertStoreWritable(storeId);
    const name = operatorName.trim();
    if (!name) throw new Error('اسم المستخدم مطلوب لفتح الدرج');
    if (!Number.isFinite(openingAmount) || openingAmount < 0) throw new Error('قيمة فتح الوردية غير صالحة');
    const openShift = (this.state.drawer_shifts || []).find((s) => s.store_id === storeId && s.status === 'open');
    if (openShift) throw new Error(`الدرج مفتوح بالفعل للمستخدم ${openShift.operator_name}`);
    const shifts = this.state.drawer_shifts || [];
    const shift: DrawerShift = {
      id: shifts.length ? Math.max(...shifts.map((s) => s.id)) + 1 : 1,
      store_id: storeId,
      operator_name: name,
      opening_amount: openingAmount,
      opening_at: new Date().toISOString(),
      status: 'open',
    };
    this.persist(
      { ...this.state, drawer_shifts: [shift, ...shifts] },
      { preferences: { active_shift_id: shift.id } },
    );
    return shift;
  }

  public getActiveDrawerShift(storeId: number): DrawerShift | null {
    const prefsShiftId = this.sharedPreferences.active_shift_id;
    const shifts = this.state.drawer_shifts || [];
    return shifts.find((s) => s.store_id === storeId && s.status === 'open' && (!prefsShiftId || s.id === prefsShiftId))
      || shifts.find((s) => s.store_id === storeId && s.status === 'open')
      || null;
  }

  public getDrawerShiftReport(storeId: number, shiftId?: number) {
    const shift = shiftId
      ? (this.state.drawer_shifts || []).find((s) => s.store_id === storeId && s.id === shiftId) || null
      : this.getActiveDrawerShift(storeId);
    if (!shift) throw new Error('لا توجد وردية مفتوحة');
    return this.buildDrawerShiftReportForShift(storeId, shift);
  }

  private buildDrawerShiftReportForShift(storeId: number, shift: DrawerShift) {
    const start = shift.opening_at;
    const end = shift.closing_at || new Date().toISOString();
    const sales = this.getSales(storeId).filter((s) => s.shift_id === shift.id || (!s.shift_id && s.created_at >= start));
    const payments = (this.state.customer_payments || []).filter((p) => p.store_id === storeId && (p.shift_id === shift.id || (!p.shift_id && p.created_at >= start)));
    const returns = this.getReturns(storeId).filter((r) => r.shift_id === shift.id || (!r.shift_id && r.created_at >= start));
    const expenses = (this.state.expenses || []).filter((e) => e.store_id === storeId && (e.shift_id === shift.id || (!e.shift_id && e.created_at >= start)));
    const inPeriod = (date: string) => {
      const at = Date.parse(date.includes('T') ? date : date.replace(' ', 'T'));
      const from = Date.parse(start);
      const to = Date.parse(end);
      return Number.isFinite(at) && at >= from && at <= to;
    };
    const shiftSales = sales.filter((s) => s.shift_id === shift.id || (!s.shift_id && inPeriod(s.created_at)));
    const shiftPayments = payments.filter((p) => p.shift_id === shift.id || (!p.shift_id && inPeriod(p.created_at)));
    const shiftReturns = returns.filter((r) => r.shift_id === shift.id || (!r.shift_id && inPeriod(r.created_at)));
    const shiftExpenses = expenses.filter((e) => e.shift_id === shift.id || (!e.shift_id && inPeriod(e.created_at)));
    const drawer = calculateUnifiedDrawerSummary({
      openingAmount: shift.opening_amount,
      sales: shiftSales,
      allSales: sales,
      payments: shiftPayments,
      returns: shiftReturns,
      expenses: shiftExpenses,
    });
    const relevantSaleIds = new Set<number>([
      ...shiftSales.map((s) => s.id),
      ...shiftReturns.map((r) => r.sale_id).filter((id): id is number => id !== null),
    ]);
    const shiftSaleItems = this.state.sale_items.filter((item) => relevantSaleIds.has(item.sale_id));
    const storeProducts = this.state.products.filter((p) => p.store_id === storeId);
    const shiftProfit = calculateUnifiedProfitReport({
      sales: shiftSales,
      saleItems: shiftSaleItems,
      returns: shiftReturns,
      expenses: shiftExpenses,
      products: storeProducts,
    });
    return {
      shift,
      sales: shiftSales,
      payments: shiftPayments,
      returns: shiftReturns,
      expenses: shiftExpenses,
      openingAmount: drawer.openingAmount,
      totalSalesVolume: drawer.totalSalesVolume,
      totalCashSales: drawer.totalCashSales,
      totalCreditSales: drawer.totalCreditSales,
      totalNetworkSales: drawer.totalNetworkSales,
      totalBankSales: drawer.totalBankSales,
      netCashInDrawer: drawer.netCashInDrawer,
      totalReturnsAmount: drawer.totalReturnsAmount,
      cashReturnsTotal: drawer.cashReturnsTotal,
      networkReturnsTotal: drawer.networkReturnsTotal,
      bankReturnsTotal: drawer.bankReturnsTotal,
      debtCreditReturnsTotal: drawer.debtCreditReturnsTotal,
      customerCreditReturnsTotal: drawer.customerCreditReturnsTotal,
      totalExpensesAmount: drawer.totalExpensesAmount,
      cashExpensesTotal: drawer.cashExpensesTotal,
      nonCashExpensesTotal: drawer.nonCashExpensesTotal,
      totalSalesCount: shiftSales.length,
      cashPayments: drawer.cashPayments,
      nonCashPayments: drawer.nonCashPayments,
      expectedCash: drawer.expectedCash,
      grossProfit: shiftProfit.grossProfit,
      netProfit: shiftProfit.netProfit,
      legacyEstimatedCostItemsCount: shiftProfit.legacyEstimatedCostItemsCount,
    };
  }

  public closeDrawerShift(storeId: number, closingAmount: number, closedBy?: string): DrawerShift & { report: ReturnType<SQLiteDatabaseHelper['getDrawerShiftReport']>; snapshot: DrawerCloseReportSnapshot } {
    this.assertStoreWritable(storeId);
    const shift = this.getActiveDrawerShift(storeId);
    if (!shift) throw new Error('لا توجد وردية مفتوحة');
    if (!Number.isFinite(closingAmount) || closingAmount < 0) throw new Error('قيمة الدرج عند الإغلاق غير صالحة');
    const closedAt = new Date().toISOString();
    const resolvedClosedBy = closedBy?.trim() || shift.operator_name;
    const shifts = (this.state.drawer_shifts || []).map((s) => s.id === shift.id && s.store_id === storeId
      ? { ...s, status: 'closed' as const, closing_amount: closingAmount, closing_at: closedAt, closed_by: resolvedClosedBy }
      : s);
    const closedShift = shifts.find((s) => s.id === shift.id)!;
    // Build report against the pending closedShift BEFORE persisting so shift status,
    // close report snapshot, and active_shift_id clearing commit inside ONE atomic transaction.
    const report = this.buildDrawerShiftReportForShift(storeId, closedShift);
    const store = this.findUserById(storeId);
    const variance = Math.round((closingAmount - report.expectedCash) * 100) / 100;
    const reportText = [
      `🧾 تقرير إغلاق الدرج الرسمي (نسخة غير قابلة للتعديل) — ${store?.store_name || 'متجري'}`,
      `رقم الوردية: #${closedShift.id}`,
      `المشغّل: ${closedShift.operator_name} | أغلقها: ${resolvedClosedBy}`,
      `وقت الفتح: ${closedShift.opening_at.replace('T', ' ').slice(0, 19)}`,
      `وقت الإغلاق: ${closedAt.replace('T', ' ').slice(0, 19)}`,
      `────────────────────────`,
      `• رصيد البداية: ${formatCurrency(report.openingAmount)}`,
      `• المقبوض نقداً من المبيعات: ${formatCurrency(report.totalCashSales)}`,
      `• تحصيل ديون نقدي: ${formatCurrency(report.cashPayments)}`,
      `• تحصيل ديون غير نقدي: ${formatCurrency(report.nonCashPayments)}`,
      `• مبيعات شبكة: ${formatCurrency(report.totalNetworkSales)}`,
      `• مبيعات تحويل بنكي: ${formatCurrency(report.totalBankSales)}`,
      `• مبيعات آجلة (ديون): ${formatCurrency(report.totalCreditSales)}`,
      `• مرتجعات نقدية (مخصومة من الدرج): ${formatCurrency(report.cashReturnsTotal)}`,
      `• إجمالي المرتجعات: ${formatCurrency(report.totalReturnsAmount)}`,
      `• مصروفات نقدية (مخصومة من الدرج): ${formatCurrency(report.cashExpensesTotal)}`,
      `• إجمالي المصروفات: ${formatCurrency(report.totalExpensesAmount)}`,
      `• مجمل الربح: ${formatCurrency(report.grossProfit)}`,
      `• صافي الربح: ${formatCurrency(report.netProfit)}`,
      `• إجمالي حجم المبيعات: ${formatCurrency(report.totalSalesVolume)} (${report.sales.length} فاتورة)`,
      `• النقد المتوقع بالدرج: ${formatCurrency(report.expectedCash)}`,
      `• النقد الفعلي عند الإغلاق: ${formatCurrency(closingAmount)}`,
      `• الفارق (عجز / زيادة): ${formatCurrency(variance)}`,
    ].join('\n');

    const existingReports = this.state.drawer_close_reports || [];
    const snapshotId = existingReports.length ? Math.max(...existingReports.map((r) => r.id)) + 1 : 1;
    const snapshot: DrawerCloseReportSnapshot = {
      id: snapshotId,
      store_id: storeId,
      shift_id: closedShift.id,
      operator_name: closedShift.operator_name,
      closed_by: resolvedClosedBy,
      opening_at: closedShift.opening_at,
      closing_at: closedAt,
      opening_amount: report.openingAmount,
      closing_amount: closingAmount,
      expected_cash: report.expectedCash,
      cash_variance: variance,
      total_sales_volume: report.totalSalesVolume,
      total_cash_sales: report.totalCashSales,
      total_credit_sales: report.totalCreditSales,
      total_network_sales: report.totalNetworkSales,
      total_bank_sales: report.totalBankSales,
      cash_payments: report.cashPayments,
      non_cash_payments: report.nonCashPayments,
      total_returns_amount: report.totalReturnsAmount,
      cash_returns_amount: report.cashReturnsTotal,
      non_cash_returns_amount: roundMoney(report.totalReturnsAmount - report.cashReturnsTotal),
      total_expenses_amount: report.totalExpensesAmount,
      cash_expenses_amount: report.cashExpensesTotal,
      non_cash_expenses_amount: report.nonCashExpensesTotal,
      gross_profit: report.grossProfit,
      net_profit: report.netProfit,
      sales_count: report.sales.length,
      returns_count: report.returns.length,
      expenses_count: report.expenses.length,
      payments_count: report.payments.length,
      report_text: reportText,
      is_immutable: true,
    };
    this.persist(
      { ...this.state, drawer_shifts: shifts, drawer_close_reports: [snapshot, ...existingReports] },
      { preferences: { active_shift_id: undefined } },
    );
    return { ...closedShift, report, snapshot };
  }

  public getDrawerCloseReports(storeId: number): DrawerCloseReportSnapshot[] {
    return (this.state.drawer_close_reports || [])
      .filter((r) => r.store_id === storeId)
      .sort((a, b) => b.closing_at.localeCompare(a.closing_at) || b.id - a.id);
  }

  // ==========================================
  // تقرير إغلاق الدرج والوردية (Z-Report)
  // ==========================================
  public getDailyZReport(store_id: number, targetDate?: string) {
    const datePrefix = targetDate || new Date().toISOString().split('T')[0];
    const storeSales = this.getSales(store_id).filter((s) => s.created_at.startsWith(datePrefix));
    const storeReturns = this.getReturns(store_id).filter((r) => r.created_at.startsWith(datePrefix));

    const salesById = new Map(this.getSales(store_id).map((s) => [s.id, s]));
    const totalReturnsAmount = roundMoney(storeReturns.reduce((acc, r) => acc + (r.amount || 0), 0));
    const cashReturnsAmount = roundMoney(storeReturns.reduce((acc, r) => acc + resolveReturnSettlementBreakdown(r, r.sale_id ? salesById.get(r.sale_id) : undefined).cashRefund, 0));
    const breakdown = calculateZReportBreakdown(storeSales, cashReturnsAmount);

    return {
      date: datePrefix,
      totalSalesCount: storeSales.length,
      totalReturnsCount: storeReturns.length,
      totalSalesVolume: breakdown.totalSalesVolume,
      totalCashSales: breakdown.totalCashSales,
      totalCreditSales: breakdown.totalCreditSales,
      totalNetworkSales: breakdown.totalNetworkSales,
      totalReturnsAmount,
      cashReturnsAmount,
      netCashInDrawer: breakdown.netCashInDrawer,
    };
  }
}


export const db = new SQLiteDatabaseHelper();
