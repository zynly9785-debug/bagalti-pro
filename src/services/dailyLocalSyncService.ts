import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type { DatabaseState } from '../db/sqlite-simulation.ts';
import {
  executeSafeRestore,
  validateBackupStructureSync,
  type BackupIntegrityReport,
  type BackupMetadata,
  type BackupBalancesSummary,
} from './backupIntegrity.ts';

export const DAILY_SYNC_FOLDER = 'بقالتي برو';
const INDEX_FILE_NAME = '.daily_sync_index.json';
const WEB_STORAGE_KEY = 'baqalati_daily_local_sync_files_v1';

export type DailySyncEntity =
  | 'product'
  | 'customer'
  | 'sale'
  | 'sale_item'
  | 'return'
  | 'expense'
  | 'customer_payment'
  | 'customer_ledger'
  | 'customer_payment_plan'
  | 'customer_communication'
  | 'customer_merge_record'
  | 'drawer_shift'
  | 'drawer_close_report'
  | 'quick_product'
  | 'store_notification'
  | 'user'
  | 'parked_sale'
  | 'subscription_package';

export type DailySyncAction = 'create' | 'update' | 'delete' | 'snapshot';

export interface DailySyncOperation {
  opId: string;
  fingerprint: string;
  entity: DailySyncEntity;
  action: DailySyncAction;
  recordId: string;
  storeId: number | null;
  occurredAt: string;
  localTime: string;
  summaryAr: string;
  data: Record<string, unknown>;
}

export interface DailySyncFileDocument {
  app: 'بقالتي برو';
  folder: typeof DAILY_SYNC_FOLDER;
  schemaVersion: 1;
  date: string;
  fileName: string;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt: string | null;
  lastSyncedAt: string;
  previousDayFile: string | null;
  operationCount: number;
  operations: DailySyncOperation[];
  latestSnapshot: {
    capturedAt: string;
    counts: Record<string, number>;
    state: Record<string, unknown>;
  };
}

export interface DailySyncIndex {
  folder: typeof DAILY_SYNC_FOLDER;
  initializedAt: string;
  activeDate: string | null;
  lastClosedDate: string | null;
  lastClosedFile: string | null;
  files: string[];
}

export interface DailySyncStatusSnapshot {
  folderName: string;
  folderReady: boolean;
  permissionStatus: 'granted' | 'prompt' | 'denied' | 'web_local';
  activeDate: string;
  activeFileName: string;
  activeFileStatus: 'open' | 'closed';
  operationCountToday: number;
  lastSyncedAt: string | null;
  lastClosedFile: string | null;
  availableFiles: string[];
  storageLocationLabel: string;
}

export interface DailyBackupFileSummary {
  fileName: string;
  date: string;
  status: 'open' | 'closed';
  sizeBytes: number;
  lastSyncedAt: string;
  operationCount: number;
  productsCount: number;
  customersCount: number;
  salesCount: number;
}

export interface BackupValidationResult {
  valid: boolean;
  error?: string;
  errors?: string[];
  warnings?: string[];
  schemaVersion?: number | null;
  metadata?: BackupMetadata;
  sha256Provided?: string | null;
  state?: DatabaseState;
  counts?: {
    users: number;
    products: number;
    customers: number;
    sales: number;
    sale_items: number;
    returns?: number;
    expenses?: number;
    customer_payments?: number;
    customer_ledger?: number;
    drawer_shifts?: number;
    drawer_close_reports?: number;
  };
  balances?: BackupBalancesSummary;
}

export function validateBackupPayload(
  raw: unknown,
  options?: { expectedStoreId?: number; requireMetadata?: boolean; allowLegacyWithoutSchemaVersion?: boolean },
): BackupValidationResult {
  const result = validateBackupStructureSync(raw, options);
  if (!result.valid || !result.state || !result.counts) {
    return {
      valid: false,
      error: result.error || 'ملف النسخة الاحتياطية غير صالح أو تالف.',
      errors: result.errors,
      warnings: result.warnings,
      schemaVersion: result.schemaVersion,
      metadata: result.metadata,
      sha256Provided: result.sha256Provided,
    };
  }
  return {
    valid: true,
    errors: result.errors,
    warnings: result.warnings,
    schemaVersion: result.schemaVersion,
    metadata: result.metadata,
    sha256Provided: result.sha256Provided,
    state: result.state,
    counts: result.counts,
    balances: result.balances,
  };
}

/**
 * Safely merges a validated backup state while protecting local authentication fields.
 * Plaintext password/pin_code from imported files are NEVER trusted or persisted.
 */
export function mergeSanitizedRestoreState(currentState: DatabaseState, candidateState: DatabaseState): DatabaseState {
  const cloned = JSON.parse(JSON.stringify(candidateState)) as DatabaseState;
  const localUsers = currentState.users || [];
  cloned.users = (cloned.users || []).map((incoming) => {
    const localMatch = localUsers.find((u) => u.id === incoming.id || (u.phone && incoming.phone && u.phone === incoming.phone));
    return {
      ...incoming,
      password: '',
      pin_code: localMatch?.pin_code || '',
      subscription_start: localMatch?.subscription_start ?? incoming.subscription_start,
      created_at: incoming.created_at || localMatch?.created_at,
    };
  });
  return {
    users: cloned.users || [],
    products: cloned.products || [],
    customers: cloned.customers || [],
    sales: cloned.sales || [],
    sale_items: cloned.sale_items || [],
    returns: cloned.returns || [],
    subscription_packages: cloned.subscription_packages || [],
    parked_sales: cloned.parked_sales || [],
    expenses: cloned.expenses || [],
    customer_payments: cloned.customer_payments || [],
    customer_ledger: cloned.customer_ledger || [],
    customer_payment_plans: cloned.customer_payment_plans || [],
    customer_communications: cloned.customer_communications || [],
    customer_merge_records: cloned.customer_merge_records || [],
    drawer_shifts: cloned.drawer_shifts || [],
    quick_products: cloned.quick_products || [],
    share_outbox: cloned.share_outbox || [],
    store_notifications: cloned.store_notifications || [],
    drawer_close_reports: cloned.drawer_close_reports || [],
    sync_tombstones: cloned.sync_tombstones || [],
  };
}

export interface DailyStorageAdapter {
  ensureFolder(): Promise<{ ready: boolean; permissionStatus: 'granted' | 'prompt' | 'denied' | 'web_local'; locationLabel: string }>;
  readText(relativePath: string): Promise<string | null>;
  writeText(relativePath: string, content: string): Promise<void>;
}

export interface DailyLocalSyncDeps {
  storage?: DailyStorageAdapter;
  now?: () => Date;
  getState?: () => DatabaseState;
}

const SYNCED_COLLECTIONS: ReadonlyArray<{
  key: keyof DatabaseState;
  entity: DailySyncEntity;
  labelAr: string;
}> = [
  { key: 'sales', entity: 'sale', labelAr: 'فاتورة بيع' },
  { key: 'sale_items', entity: 'sale_item', labelAr: 'بند فاتورة' },
  { key: 'returns', entity: 'return', labelAr: 'مرتجع مبيعات' },
  { key: 'expenses', entity: 'expense', labelAr: 'سند مصروف' },
  { key: 'products', entity: 'product', labelAr: 'حركة منتج/مخزون' },
  { key: 'customers', entity: 'customer', labelAr: 'بيانات عميل' },
  { key: 'customer_payments', entity: 'customer_payment', labelAr: 'سند سداد عميل' },
  { key: 'customer_ledger', entity: 'customer_ledger', labelAr: 'حركة كشف حساب عميل' },
  { key: 'customer_payment_plans', entity: 'customer_payment_plan', labelAr: 'خطة سداد عميل' },
  { key: 'customer_communications', entity: 'customer_communication', labelAr: 'تواصل مع عميل' },
  { key: 'customer_merge_records', entity: 'customer_merge_record', labelAr: 'دمج عملاء' },
  { key: 'drawer_shifts', entity: 'drawer_shift', labelAr: 'حركة صندوق/وردية' },
  { key: 'drawer_close_reports', entity: 'drawer_close_report', labelAr: 'تقرير إغلاق يومي' },
  { key: 'quick_products', entity: 'quick_product', labelAr: 'اختصار صنف سريع' },
  { key: 'store_notifications', entity: 'store_notification', labelAr: 'إشعار إدارة' },
  { key: 'users', entity: 'user', labelAr: 'بيانات متجر/مستخدم' },
  { key: 'parked_sales', entity: 'parked_sale', labelAr: 'فاتورة معلقة' },
  { key: 'subscription_packages', entity: 'subscription_package', labelAr: 'باقة اشتراك' },
];

export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getLocalTimeString(date: Date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

export function msUntilNextMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    50,
  );
  return Math.max(1000, nextMidnight.getTime() - now.getTime());
}

function stableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stripTransientFields(record: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  const keys = Object.keys(record).sort();
  for (const key of keys) {
    if (key === '_sync_updated_at' || key === 'password' || key === 'pin_code') continue;
    clean[key] = record[key];
  }
  return clean;
}

export function sanitizeStateForLocalFile(state: DatabaseState): {
  counts: Record<string, number>;
  state: Record<string, unknown>;
} {
  const raw = JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
  if (Array.isArray(raw.users)) {
    raw.users = raw.users.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const { password: _pwd, pin_code: _pin, ...safeUser } = entry as Record<string, unknown>;
      return safeUser;
    });
  }
  const counts: Record<string, number> = {};
  for (const col of SYNCED_COLLECTIONS) {
    const arr = raw[col.key];
    counts[String(col.key)] = Array.isArray(arr) ? arr.length : 0;
  }
  return { counts, state: raw };
}

function getRecordKey(row: Record<string, unknown>, fallbackIndex: number): string {
  if (row.id !== undefined && row.id !== null) return String(row.id);
  if (row.entity !== undefined && row.store_id !== undefined && row.sync_id) {
    return `${row.store_id}:${row.entity}:${row.sync_id}`;
  }
  if (row.product_id !== undefined && row.store_id !== undefined) return `${row.store_id}:${row.product_id}`;
  if (row.sync_id) return String(row.sync_id);
  return `idx_${fallbackIndex}`;
}

function describeOperation(
  entity: DailySyncEntity,
  labelAr: string,
  action: DailySyncAction,
  recordId: string,
  row: Record<string, unknown>,
): string {
  const actionLabel = action === 'create' ? 'إضافة' : action === 'update' ? 'تحديث' : action === 'delete' ? 'حذف' : 'حفظ';
  if (entity === 'sale') {
    const total = Number(row.total_amount ?? 0);
    return `${actionLabel} ${labelAr} #${recordId}${Number.isFinite(total) ? ` (${total})` : ''}`;
  }
  if (entity === 'product') {
    const name = String(row.name || '').trim();
    return `${actionLabel} ${labelAr}${name ? `: ${name}` : ` #${recordId}`}`;
  }
  if (entity === 'customer') {
    const name = String(row.name || '').trim();
    return `${actionLabel} ${labelAr}${name ? `: ${name}` : ` #${recordId}`}`;
  }
  if (entity === 'expense') {
    const title = String(row.title || row.category || '').trim();
    const amount = Number(row.amount ?? 0);
    return `${actionLabel} ${labelAr}${title ? `: ${title}` : ''}${Number.isFinite(amount) && amount > 0 ? ` (${amount})` : ''}`;
  }
  if (entity === 'customer_payment') {
    const amount = Number(row.amount ?? 0);
    return `${actionLabel} ${labelAr} #${recordId}${Number.isFinite(amount) ? ` (${amount})` : ''}`;
  }
  if (entity === 'user') {
    const storeName = String(row.store_name || row.owner_name || '').trim();
    return `${actionLabel} ${labelAr}${storeName ? `: ${storeName}` : ` #${recordId}`}`;
  }
  return `${actionLabel} ${labelAr} #${recordId}`;
}

export function extractDatabaseDeltaOperations(
  previousState: DatabaseState | undefined,
  nextState: DatabaseState,
  occurredAtDate: Date = new Date(),
): DailySyncOperation[] {
  const occurredAt = occurredAtDate.toISOString();
  const localTime = getLocalTimeString(occurredAtDate);
  const ops: DailySyncOperation[] = [];

  for (const col of SYNCED_COLLECTIONS) {
    const nextList = Array.isArray(nextState[col.key]) ? (nextState[col.key] as Array<Record<string, unknown>>) : [];
    const prevList = previousState && Array.isArray(previousState[col.key])
      ? (previousState[col.key] as Array<Record<string, unknown>>)
      : [];

    const prevMap = new Map<string, { cleanJson: string; clean: Record<string, unknown> }>();
    prevList.forEach((row, index) => {
      const key = getRecordKey(row, index);
      const clean = stripTransientFields(row);
      prevMap.set(key, { cleanJson: JSON.stringify(clean), clean });
    });

    const nextKeys = new Set<string>();
    nextList.forEach((row, index) => {
      const key = getRecordKey(row, index);
      nextKeys.add(key);
      const clean = stripTransientFields(row);
      const cleanJson = JSON.stringify(clean);
      const prevEntry = prevMap.get(key);

      if (!prevEntry) {
        const fingerprint = stableHash(`${col.entity}|create|${key}|${cleanJson}`);
        ops.push({
          opId: `${col.entity}:${key}:create:${fingerprint}`,
          fingerprint,
          entity: col.entity,
          action: 'create',
          recordId: key,
          storeId: typeof clean.store_id === 'number' ? clean.store_id : null,
          occurredAt,
          localTime,
          summaryAr: describeOperation(col.entity, col.labelAr, 'create', key, clean),
          data: clean,
        });
      } else if (prevEntry.cleanJson !== cleanJson) {
        const fingerprint = stableHash(`${col.entity}|update|${key}|${cleanJson}`);
        ops.push({
          opId: `${col.entity}:${key}:update:${fingerprint}`,
          fingerprint,
          entity: col.entity,
          action: 'update',
          recordId: key,
          storeId: typeof clean.store_id === 'number' ? clean.store_id : null,
          occurredAt,
          localTime,
          summaryAr: describeOperation(col.entity, col.labelAr, 'update', key, clean),
          data: clean,
        });
      }
    });

    if (previousState) {
      prevMap.forEach((prevEntry, key) => {
        if (!nextKeys.has(key)) {
          const fingerprint = stableHash(`${col.entity}|delete|${key}|${prevEntry.cleanJson}`);
          ops.push({
            opId: `${col.entity}:${key}:delete:${fingerprint}`,
            fingerprint,
            entity: col.entity,
            action: 'delete',
            recordId: key,
            storeId: typeof prevEntry.clean.store_id === 'number' ? prevEntry.clean.store_id : null,
            occurredAt,
            localTime,
            summaryAr: describeOperation(col.entity, col.labelAr, 'delete', key, prevEntry.clean),
            data: prevEntry.clean,
          });
        }
      });
    }
  }

  return ops;
}

class WebLocalStorageDailyAdapter implements DailyStorageAdapter {
  private readStore(): Record<string, string> {
    if (typeof localStorage === 'undefined') return {};
    try {
      const raw = localStorage.getItem(WEB_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private writeStore(store: Record<string, string>): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignore quota issues cleanly
    }
  }

  async ensureFolder() {
    const store = this.readStore();
    if (!store['__folder_created__']) {
      store['__folder_created__'] = new Date().toISOString();
      this.writeStore(store);
    }
    return {
      ready: true,
      permissionStatus: 'web_local' as const,
      locationLabel: `التخزين المحلي (${DAILY_SYNC_FOLDER}/)`,
    };
  }

  async readText(relativePath: string): Promise<string | null> {
    const store = this.readStore();
    return store[relativePath] ?? null;
  }

  async writeText(relativePath: string, content: string): Promise<void> {
    const store = this.readStore();
    store[relativePath] = content;
    this.writeStore(store);
  }
}

class CapacitorAndroidDailyAdapter implements DailyStorageAdapter {
  private activeDirectory: Directory = Directory.Documents;
  private permissionRequested = false;
  private permissionStatus: 'granted' | 'prompt' | 'denied' = 'prompt';
  private readonly webFallback = new WebLocalStorageDailyAdapter();

  private async ensurePermissions(): Promise<'granted' | 'prompt' | 'denied'> {
    try {
      const status = await Filesystem.checkPermissions();
      if (status.publicStorage === 'granted') {
        this.permissionStatus = 'granted';
        return 'granted';
      }
      if (!this.permissionRequested) {
        this.permissionRequested = true;
        const requested = await Filesystem.requestPermissions();
        this.permissionStatus = requested.publicStorage === 'granted' ? 'granted' : 'denied';
        return this.permissionStatus;
      }
      this.permissionStatus = status.publicStorage === 'denied' ? 'denied' : 'prompt';
      return this.permissionStatus;
    } catch {
      this.permissionStatus = 'granted';
      return 'granted';
    }
  }

  async ensureFolder() {
    const perm = await this.ensurePermissions();
    for (const candidateDir of [Directory.Documents, Directory.Data]) {
      try {
        await Filesystem.mkdir({
          path: DAILY_SYNC_FOLDER,
          directory: candidateDir,
          recursive: true,
        });
        this.activeDirectory = candidateDir;
        await this.webFallback.ensureFolder();
        return {
          ready: true,
          permissionStatus: perm,
          locationLabel:
            candidateDir === Directory.Documents
              ? `مدير الملفات / Documents / ${DAILY_SYNC_FOLDER}`
              : `تخزين التطبيق الآمن / ${DAILY_SYNC_FOLDER}`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        if (msg.includes('exist')) {
          this.activeDirectory = candidateDir;
          await this.webFallback.ensureFolder();
          return {
            ready: true,
            permissionStatus: perm,
            locationLabel:
              candidateDir === Directory.Documents
                ? `مدير الملفات / Documents / ${DAILY_SYNC_FOLDER}`
                : `تخزين التطبيق الآمن / ${DAILY_SYNC_FOLDER}`,
          };
        }
      }
    }
    return {
      ready: false,
      permissionStatus: perm,
      locationLabel: `التخزين الاحتياطي المحلي (${DAILY_SYNC_FOLDER}/)`,
    };
  }

  async readText(relativePath: string): Promise<string | null> {
    try {
      const res = await Filesystem.readFile({
        path: `${DAILY_SYNC_FOLDER}/${relativePath}`,
        directory: this.activeDirectory,
        encoding: Encoding.UTF8,
      });
      return typeof res.data === 'string' ? res.data : null;
    } catch {
      return this.webFallback.readText(relativePath);
    }
  }

  async writeText(relativePath: string, content: string): Promise<void> {
    await this.webFallback.writeText(relativePath, content);
    try {
      await Filesystem.writeFile({
        path: `${DAILY_SYNC_FOLDER}/${relativePath}`,
        data: content,
        directory: this.activeDirectory,
        encoding: Encoding.UTF8,
        recursive: true,
      });
    } catch {
      try {
        await Filesystem.writeFile({
          path: `${DAILY_SYNC_FOLDER}/${relativePath}`,
          data: content,
          directory: Directory.Data,
          encoding: Encoding.UTF8,
          recursive: true,
        });
      } catch {
        // Protected by webFallback local mirror
      }
    }
  }
}

export function createDailyLocalSyncManager(deps?: DailyLocalSyncDeps) {
  const getNow = () => (deps?.now ? deps.now() : new Date());
  const storage: DailyStorageAdapter =
    deps?.storage ??
    (Capacitor.isNativePlatform() ? new CapacitorAndroidDailyAdapter() : new WebLocalStorageDailyAdapter());

  let queue: Promise<void> = Promise.resolve();
  let folderReady = false;
  let permissionStatus: 'granted' | 'prompt' | 'denied' | 'web_local' = 'web_local';
  let locationLabel = `التخزين المحلي (${DAILY_SYNC_FOLDER}/)`;
  let cachedIndex: DailySyncIndex | null = null;
  const cachedDocs = new Map<string, DailySyncFileDocument>();
  const statusListeners = new Set<(status: DailySyncStatusSnapshot) => void>();
  let midnightTimer: ReturnType<typeof setTimeout> | null = null;
  let stateGetter: (() => DatabaseState) | undefined = deps?.getState;
  let lastSyncedState: DatabaseState | undefined;

  const emptyState = (): DatabaseState => ({
    users: [],
    products: [],
    customers: [],
    sales: [],
    sale_items: [],
    returns: [],
    subscription_packages: [],
    parked_sales: [],
    expenses: [],
    customer_payments: [],
    customer_ledger: [],
    customer_payment_plans: [],
    customer_communications: [],
    customer_merge_records: [],
    drawer_shifts: [],
    quick_products: [],
    share_outbox: [],
    store_notifications: [],
    drawer_close_reports: [],
    sync_tombstones: [],
  });

  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };

  const loadIndex = async (now: Date): Promise<DailySyncIndex> => {
    if (cachedIndex) return cachedIndex;
    const raw = await storage.readText(INDEX_FILE_NAME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as DailySyncIndex;
        if (parsed && parsed.folder === DAILY_SYNC_FOLDER) {
          cachedIndex = {
            folder: DAILY_SYNC_FOLDER,
            initializedAt: parsed.initializedAt || now.toISOString(),
            activeDate: parsed.activeDate || null,
            lastClosedDate: parsed.lastClosedDate || null,
            lastClosedFile: parsed.lastClosedFile || null,
            files: Array.isArray(parsed.files) ? parsed.files : [],
          };
          return cachedIndex;
        }
      } catch {
        // Reconstruct below
      }
    }
    cachedIndex = {
      folder: DAILY_SYNC_FOLDER,
      initializedAt: now.toISOString(),
      activeDate: null,
      lastClosedDate: null,
      lastClosedFile: null,
      files: [],
    };
    return cachedIndex;
  };

  const saveIndex = async (index: DailySyncIndex): Promise<void> => {
    cachedIndex = index;
    await storage.writeText(INDEX_FILE_NAME, JSON.stringify(index, null, 2));
  };

  const loadDayDoc = async (dateKey: string): Promise<DailySyncFileDocument | null> => {
    const cached = cachedDocs.get(dateKey);
    if (cached) return cached;
    const raw = await storage.readText(`${dateKey}.json`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as DailySyncFileDocument;
      if (parsed && parsed.date === dateKey && Array.isArray(parsed.operations)) {
        cachedDocs.set(dateKey, parsed);
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  };

  const saveDayDoc = async (doc: DailySyncFileDocument): Promise<void> => {
    doc.operationCount = doc.operations.length;
    cachedDocs.set(doc.date, doc);
    await storage.writeText(doc.fileName, JSON.stringify(doc, null, 2));
  };

  const createOpenDayDoc = (
    dateKey: string,
    now: Date,
    previousDayFile: string | null,
    snapshotSource: DatabaseState,
  ): DailySyncFileDocument => {
    const sanitized = sanitizeStateForLocalFile(snapshotSource);
    const iso = now.toISOString();
    return {
      app: 'بقالتي برو',
      folder: DAILY_SYNC_FOLDER,
      schemaVersion: 1,
      date: dateKey,
      fileName: `${dateKey}.json`,
      status: 'open',
      openedAt: iso,
      closedAt: null,
      lastSyncedAt: iso,
      previousDayFile,
      operationCount: 0,
      operations: [],
      latestSnapshot: {
        capturedAt: iso,
        counts: sanitized.counts,
        state: sanitized.state,
      },
    };
  };

  const emitStatus = async () => {
    if (!statusListeners.size) return;
    const snap = await buildStatusSnapshot();
    statusListeners.forEach((listener) => listener(snap));
  };

  const ensureFolderInternal = async () => {
    if (!folderReady) {
      const res = await storage.ensureFolder();
      folderReady = res.ready;
      permissionStatus = res.permissionStatus;
      locationLabel = res.locationLabel;
    }
  };

  const ensureActiveDayInternal = async (
    now: Date,
    snapshotSource?: DatabaseState,
  ): Promise<{ doc: DailySyncFileDocument; index: DailySyncIndex; rolledOver: boolean }> => {
    await ensureFolderInternal();
    const todayKey = getLocalDateKey(now);
    const index = await loadIndex(now);
    const currentDbState = snapshotSource ?? (stateGetter ? stateGetter() : emptyState());
    let rolledOver = false;
    let previousDayFile: string | null = index.lastClosedFile;

    if (index.activeDate && index.activeDate !== todayKey) {
      const oldDateKey = index.activeDate;
      const prevDoc = await loadDayDoc(oldDateKey);
      if (prevDoc && prevDoc.status !== 'closed') {
        prevDoc.status = 'closed';
        prevDoc.closedAt = now.toISOString();
        prevDoc.lastSyncedAt = now.toISOString();
        await saveDayDoc(prevDoc);
      }
      previousDayFile = `${oldDateKey}.json`;
      index.lastClosedDate = oldDateKey;
      index.lastClosedFile = previousDayFile;
      if (!index.files.includes(previousDayFile)) {
        index.files.push(previousDayFile);
      }
      rolledOver = true;
    }

    let todayDoc = await loadDayDoc(todayKey);
    if (!todayDoc) {
      todayDoc = createOpenDayDoc(todayKey, now, previousDayFile, currentDbState);
      await saveDayDoc(todayDoc);
    } else if (todayDoc.status === 'closed') {
      todayDoc.status = 'open';
      todayDoc.closedAt = null;
      await saveDayDoc(todayDoc);
    }

    if (!index.files.includes(todayDoc.fileName)) {
      index.files.push(todayDoc.fileName);
    }
    if (index.activeDate !== todayKey || rolledOver) {
      index.activeDate = todayKey;
      await saveIndex(index);
    } else if (!cachedIndex) {
      await saveIndex(index);
    }

    return { doc: todayDoc, index, rolledOver };
  };

  const buildStatusSnapshot = async (): Promise<DailySyncStatusSnapshot> => {
    const now = getNow();
    const todayKey = getLocalDateKey(now);
    const index = await loadIndex(now);
    const activeDate = index.activeDate || todayKey;
    const activeDoc = await loadDayDoc(activeDate);
    return {
      folderName: DAILY_SYNC_FOLDER,
      folderReady,
      permissionStatus,
      activeDate,
      activeFileName: `${activeDate}.json`,
      activeFileStatus: activeDoc?.status || 'open',
      operationCountToday: activeDoc?.operationCount ?? 0,
      lastSyncedAt: activeDoc?.lastSyncedAt ?? null,
      lastClosedFile: index.lastClosedFile,
      availableFiles: [...index.files],
      storageLocationLabel: locationLabel,
    };
  };

  const initialize = (initialState?: DatabaseState): Promise<DailySyncStatusSnapshot> =>
    enqueue(async () => {
      const now = getNow();
      await ensureActiveDayInternal(now, initialState);
      if (initialState) {
        lastSyncedState = JSON.parse(JSON.stringify(initialState)) as DatabaseState;
      }
      const snap = await buildStatusSnapshot();
      statusListeners.forEach((listener) => listener(snap));
      return snap;
    });

  const syncDatabaseChange = (
    previousState: DatabaseState | undefined,
    nextState: DatabaseState,
    explicitNow?: Date,
  ): Promise<DailySyncStatusSnapshot> =>
    enqueue(async () => {
      const now = explicitNow ?? getNow();
      const { doc } = await ensureActiveDayInternal(now, nextState);
      const effectivePrev = previousState ?? lastSyncedState;
      const deltaOps = extractDatabaseDeltaOperations(effectivePrev, nextState, now);

      const seenOpIds = new Set(doc.operations.map((op) => op.opId));
      let changed = false;
      for (const op of deltaOps) {
        if (!seenOpIds.has(op.opId)) {
          doc.operations.push(op);
          seenOpIds.add(op.opId);
          changed = true;
        }
      }

      const sanitized = sanitizeStateForLocalFile(nextState);
      const prevSnapJson = JSON.stringify(doc.latestSnapshot?.state || {});
      const nextSnapJson = JSON.stringify(sanitized.state);
      if (changed || prevSnapJson !== nextSnapJson) {
        doc.lastSyncedAt = now.toISOString();
        doc.latestSnapshot = {
          capturedAt: doc.lastSyncedAt,
          counts: sanitized.counts,
          state: sanitized.state,
        };
        await saveDayDoc(doc);
      }

      lastSyncedState = JSON.parse(JSON.stringify(nextState)) as DatabaseState;
      const snap = await buildStatusSnapshot();
      statusListeners.forEach((listener) => listener(snap));
      return snap;
    });

  const checkMidnightRollover = (explicitNow?: Date): Promise<{ rolledOver: boolean; status: DailySyncStatusSnapshot }> =>
    enqueue(async () => {
      const now = explicitNow ?? getNow();
      const { rolledOver } = await ensureActiveDayInternal(now);
      const status = await buildStatusSnapshot();
      statusListeners.forEach((listener) => listener(status));
      return { rolledOver, status };
    });

  const readDailyFile = async (dateKey?: string): Promise<DailySyncFileDocument | null> =>
    enqueue(async () => {
      const targetKey = dateKey || getLocalDateKey(getNow());
      return loadDayDoc(targetKey);
    });

  const getStatus = (): Promise<DailySyncStatusSnapshot> => enqueue(buildStatusSnapshot);

  const subscribeStatus = (listener: (status: DailySyncStatusSnapshot) => void): (() => void) => {
    statusListeners.add(listener);
    void getStatus().then((snap) => listener(snap)).catch(() => undefined);
    return () => {
      statusListeners.delete(listener);
    };
  };

  const scheduleNextMidnightCheck = () => {
    if (midnightTimer) {
      clearTimeout(midnightTimer);
      midnightTimer = null;
    }
    const waitMs = msUntilNextMidnight(getNow());
    midnightTimer = setTimeout(() => {
      void checkMidnightRollover().finally(() => {
        scheduleNextMidnightCheck();
      });
    }, waitMs);
  };

  const startLifecycle = (getDbState: () => DatabaseState): (() => void) => {
    stateGetter = getDbState;
    void initialize(getDbState());
    scheduleNextMidnightCheck();

    const handleResume = () => {
      void checkMidnightRollover().then(() => scheduleNextMidnightCheck());
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        handleResume();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleResume);
    }

    let capListenerPromise: Promise<{ remove: () => Promise<void> }> | null = null;
    if (Capacitor.isNativePlatform()) {
      capListenerPromise = CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) handleResume();
      });
    }

    return () => {
      if (midnightTimer) {
        clearTimeout(midnightTimer);
        midnightTimer = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleResume);
      }
      if (capListenerPromise) {
        void capListenerPromise.then((handle) => handle.remove()).catch(() => undefined);
      }
    };
  };

  const listDailyFiles = (): Promise<DailyBackupFileSummary[]> =>
    enqueue(async () => {
      const now = getNow();
      const index = await loadIndex(now);
      const summaries: DailyBackupFileSummary[] = [];
      const uniqueFiles = Array.from(new Set(index.files)).sort((a, b) => b.localeCompare(a));
      for (const fileName of uniqueFiles) {
        const dateKey = fileName.replace(/\.json$/i, '');
        const raw = await storage.readText(fileName);
        if (!raw) continue;
        try {
          const doc = JSON.parse(raw) as DailySyncFileDocument;
          if (!doc || !doc.latestSnapshot?.state) continue;
          const sizeBytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(raw).byteLength : raw.length;
          const counts = doc.latestSnapshot.counts || {};
          summaries.push({
            fileName: doc.fileName || fileName,
            date: doc.date || dateKey,
            status: doc.status === 'closed' ? 'closed' : 'open',
            sizeBytes,
            lastSyncedAt: doc.lastSyncedAt || doc.openedAt || now.toISOString(),
            operationCount: Number(doc.operationCount ?? doc.operations?.length ?? 0),
            productsCount: Number(counts.products ?? (Array.isArray(doc.latestSnapshot.state.products) ? doc.latestSnapshot.state.products.length : 0)),
            customersCount: Number(counts.customers ?? (Array.isArray(doc.latestSnapshot.state.customers) ? doc.latestSnapshot.state.customers.length : 0)),
            salesCount: Number(counts.sales ?? (Array.isArray(doc.latestSnapshot.state.sales) ? doc.latestSnapshot.state.sales.length : 0)),
          });
        } catch {
          // Skip unreadable files without crashing backup browser.
        }
      }
      return summaries;
    });

  const savePreRestoreSafetySnapshot = async (currentState: DatabaseState): Promise<string> => {
    const now = getNow();
    const sanitized = sanitizeStateForLocalFile(currentState);
    const safetyFileName = '__pre_restore_safety__.json';
    await storage.writeText(
      safetyFileName,
      JSON.stringify({
        app: 'بقالتي برو',
        kind: 'pre_restore_safety',
        capturedAt: now.toISOString(),
        counts: sanitized.counts,
        state: sanitized.state,
      }),
    );
    return safetyFileName;
  };

  const restoreFromDailyFile = (
    dateKey: string,
    currentState: DatabaseState,
    applyState: (nextState: DatabaseState) => Promise<void> | void,
    options?: {
      expectedStoreId?: number;
      setWritesPaused?: (paused: boolean) => void;
      setSyncPaused?: (paused: boolean) => void;
      getCurrentState?: () => DatabaseState;
    },
  ): Promise<{ restoredDate: string; safetyFile: string; counts: NonNullable<BackupValidationResult['counts']>; integrity?: BackupIntegrityReport }> =>
    enqueue(async () => {
      const cleanDate = dateKey.replace(/\.json$/i, '').trim();
      const doc = await loadDayDoc(cleanDate);
      if (!doc) {
        throw new Error(`تعذر العثور على الملف اليومي ${cleanDate}.json أو أن الملف تالف.`);
      }

      let latestAppliedState: DatabaseState = JSON.parse(JSON.stringify(currentState)) as DatabaseState;
      const gateResult = await executeSafeRestore({
        rawPayload: doc,
        expectedStoreId: options?.expectedStoreId,
        getCurrentState: () => (options?.getCurrentState ? options.getCurrentState() : latestAppliedState),
        mergeState: (snapshot, candidate) => mergeSanitizedRestoreState(snapshot, candidate),
        saveSafetySnapshot: (snapshot) => savePreRestoreSafetySnapshot(snapshot),
        applyAtomicRestore: async (nextState) => {
          await applyState(nextState);
          latestAppliedState = JSON.parse(JSON.stringify(nextState)) as DatabaseState;
        },
        rollbackAtomicRestore: async (prevState) => {
          await applyState(prevState);
          latestAppliedState = JSON.parse(JSON.stringify(prevState)) as DatabaseState;
        },
        setWritesPaused: options?.setWritesPaused,
        setSyncPaused: options?.setSyncPaused,
      });

      lastSyncedState = JSON.parse(JSON.stringify(latestAppliedState)) as DatabaseState;
      return {
        restoredDate: cleanDate,
        safetyFile: gateResult.safetyFile,
        counts: gateResult.counts,
        integrity: gateResult.report,
      };
    });

  const resetActiveAccountCache = () => {
    cachedIndex = null;
    cachedDocs.clear();
    lastSyncedState = undefined;
    folderReady = false;
  };

  return {
    initialize,
    syncDatabaseChange,
    checkMidnightRollover,
    readDailyFile,
    listDailyFiles,
    savePreRestoreSafetySnapshot,
    restoreFromDailyFile,
    getStatus,
    subscribeStatus,
    startLifecycle,
    emitStatus,
    resetActiveAccountCache,
  };
}

export const dailyLocalSync = createDailyLocalSyncManager();

export function downloadDailySyncFileOffline(doc: DailySyncFileDocument): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false;
  }
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${DAILY_SYNC_FOLDER}-${doc.fileName}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return true;
}
