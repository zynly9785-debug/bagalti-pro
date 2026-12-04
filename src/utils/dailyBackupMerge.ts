import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type {
  Customer,
  CustomerCommunication,
  CustomerLedgerEntry,
  CustomerMergeRecord,
  CustomerPayment,
  CustomerPaymentPlan,
  DrawerCloseReportSnapshot,
  DrawerShift,
  Expense,
  ParkedSale,
  Product,
  ReturnItem,
  Sale,
  SaleItem,
  ShareOutboxItem,
  StoreNotification,
  SubscriptionPackage,
  User,
} from '../types/index.ts';

export const DAILY_BACKUP_FOLDER = 'بقالتي برو';
export const DAILY_BACKUP_FILE_PREFIX = 'بقالتي_برو_';
export const DAILY_BACKUP_FILE_EXT = '.json';

export type DailyOperationType =
  | 'invoice'
  | 'return'
  | 'receipt_voucher'
  | 'expense_voucher'
  | 'report'
  | 'snapshot_sync';

export interface DailyOperationRecord {
  op_key: string;
  type: DailyOperationType;
  title: string;
  reference?: string;
  amount: number;
  store_id: number;
  created_at: string;
  updated_at: string;
  payload?: Record<string, unknown>;
}

export interface DailyBackupSummary {
  invoices_count: number;
  invoices_total: number;
  returns_count: number;
  returns_total: number;
  receipt_vouchers_count: number;
  receipt_vouchers_total: number;
  expense_vouchers_count: number;
  expense_vouchers_total: number;
  reports_count: number;
}

export interface DailyBackupFilePayload {
  app: 'بقالتي برو';
  schema_version: 2;
  date: string;
  store_id: number;
  created_at: string;
  updated_at: string;
  rollover_source: 'midnight' | 'startup' | 'operation' | 'manual' | 'resume';
  daily_operations: DailyOperationRecord[];
  daily_summary: DailyBackupSummary;
  database_snapshot: DatabaseState;
}

export interface BackupSnapshotInput {
  state: Partial<DatabaseState>;
  date?: string;
  updatedAt?: string;
}

/**
 * Formats a Date into local YYYY-MM-DD (e.g. 2026-11-30) respecting the device timezone.
 */
export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getDailyBackupFileName(dateKey: string): string {
  const clean = dateKey.trim();
  return `${DAILY_BACKUP_FILE_PREFIX}${clean}${DAILY_BACKUP_FILE_EXT}`;
}

export function getDailyBackupRelativePath(dateKey: string): string {
  return `${DAILY_BACKUP_FOLDER}/${getDailyBackupFileName(dateKey)}`;
}

/**
 * Calculates milliseconds remaining until the next local 12:00 midnight (00:00:00.100).
 */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    100,
  );
  return Math.max(250, nextMidnight.getTime() - now.getTime());
}

export function recomputeDailySummary(operations: DailyOperationRecord[]): DailyBackupSummary {
  const summary: DailyBackupSummary = {
    invoices_count: 0,
    invoices_total: 0,
    returns_count: 0,
    returns_total: 0,
    receipt_vouchers_count: 0,
    receipt_vouchers_total: 0,
    expense_vouchers_count: 0,
    expense_vouchers_total: 0,
    reports_count: 0,
  };

  for (const op of operations) {
    const amount = Number.isFinite(Number(op.amount)) ? Number(op.amount) : 0;
    if (op.type === 'invoice') {
      summary.invoices_count += 1;
      summary.invoices_total += amount;
    } else if (op.type === 'return') {
      summary.returns_count += 1;
      summary.returns_total += amount;
    } else if (op.type === 'receipt_voucher') {
      summary.receipt_vouchers_count += 1;
      summary.receipt_vouchers_total += amount;
    } else if (op.type === 'expense_voucher') {
      summary.expense_vouchers_count += 1;
      summary.expense_vouchers_total += amount;
    } else if (op.type === 'report') {
      summary.reports_count += 1;
    }
  }

  return summary;
}

/**
 * Upserts a daily operation strictly by `op_key` so retries, edits, or manual backups never create duplicates.
 */
export function upsertDailyOperation(
  existingOps: DailyOperationRecord[],
  incoming: DailyOperationRecord,
): DailyOperationRecord[] {
  const dedupMap = new Map<string, DailyOperationRecord>();
  for (const op of existingOps) {
    if (!op || !op.op_key || op.type === 'snapshot_sync') continue;
    dedupMap.set(op.op_key, op);
  }
  if (incoming.type !== 'snapshot_sync') {
    const previous = dedupMap.get(incoming.op_key);
    dedupMap.set(incoming.op_key, {
      ...previous,
      ...incoming,
      created_at: previous?.created_at || incoming.created_at,
      updated_at: incoming.updated_at || new Date().toISOString(),
    });
  }
  return Array.from(dedupMap.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function createEmptyDatabaseState(): DatabaseState {
  return {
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
  };
}

/**
 * Token-based collection merger:
 * Matches an incoming row against existing rows if ANY non-empty identity token overlaps
 * (for example, `id` across days AND/OR `sync_id` added later AND/OR `receipt_number` / `idempotency_key`).
 * Later snapshots update fields of the matching record in place without ever creating duplicates.
 */
function mergeCollectionByTokens<T extends Record<string, unknown>>(
  collections: Array<T[] | undefined>,
  getTokens: (item: T) => string[],
  mergeItem?: (previous: T, next: T) => T,
): T[] {
  const result: T[] = [];
  const tokenToIndex = new Map<string, number>();

  for (const list of collections) {
    if (!Array.isArray(list)) continue;
    for (const rawItem of list) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const tokens = getTokens(rawItem).filter((t) => t.length > 0);
      if (tokens.length === 0) continue;

      let matchedIndex: number | undefined;
      for (const token of tokens) {
        const idx = tokenToIndex.get(token);
        if (idx !== undefined) {
          matchedIndex = idx;
          break;
        }
      }

      if (matchedIndex === undefined) {
        const nextIndex = result.length;
        result.push({ ...rawItem });
        for (const token of tokens) {
          tokenToIndex.set(token, nextIndex);
        }
      } else {
        const prev = result[matchedIndex];
        const merged = mergeItem ? mergeItem(prev, rawItem) : { ...prev, ...rawItem };
        result[matchedIndex] = merged;
        const combinedTokens = new Set([...tokens, ...getTokens(merged).filter((t) => t.length > 0)]);
        for (const token of combinedTokens) {
          tokenToIndex.set(token, matchedIndex);
        }
      }
    }
  }

  return result;
}

function nonEmpty(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function normalizeUserRecord(prev: User, next: User): User {
  return {
    ...prev,
    ...next,
    password: next.password || prev.password || '',
    pin_code: next.pin_code || prev.pin_code || '',
    subscription_end: Math.max(Number(prev.subscription_end) || 0, Number(next.subscription_end) || 0) || next.subscription_end || prev.subscription_end,
  };
}

function normalizeProductRecord(prev: Product, next: Product): Product {
  const nextFactor =
    Number.isFinite(next.base_units_per_sale_unit) && (next.base_units_per_sale_unit || 0) > 0
      ? next.base_units_per_sale_unit
      : prev.base_units_per_sale_unit;
  return {
    ...prev,
    ...next,
    sync_id: next.sync_id || prev.sync_id,
    base_units_per_sale_unit: nextFactor,
  };
}

/**
 * Merges chronological daily backup snapshots (and current state as fallback/live baseline)
 * into a single unified DatabaseState with ZERO duplicates across all entities.
 * Records missing/deleted in current state are recovered from earlier backups,
 * while newer snapshots update existing entities in place rather than duplicating rows.
 */
export function mergeBackupSnapshotsWithoutDuplicates(
  currentState: Partial<DatabaseState> | null | undefined,
  chronologicalSnapshots: BackupSnapshotInput[],
): DatabaseState {
  const sortedSnapshots = [...chronologicalSnapshots].sort((a, b) => {
    const aDate = a.date || '';
    const bDate = b.date || '';
    if (aDate !== bDate) return aDate.localeCompare(bDate);
    return (a.updatedAt || '').localeCompare(b.updatedAt || '');
  });

  const states: Array<Partial<DatabaseState>> = [
    ...sortedSnapshots.map((s) => s.state || {}),
    ...(currentState ? [currentState] : []),
  ];

  const users = mergeCollectionByTokens<User & Record<string, unknown>>(
    states.map((s) => s.users as Array<User & Record<string, unknown>> | undefined),
    (u) => [
      nonEmpty(u.phone) ? `phone:${nonEmpty(u.phone)}` : '',
      u.id !== undefined ? `id:${u.id}` : '',
    ],
    (prev, next) => normalizeUserRecord(prev as User, next as User) as User & Record<string, unknown>,
  ) as unknown as User[];

  const products = mergeCollectionByTokens<Product & Record<string, unknown>>(
    states.map((s) => s.products as Array<Product & Record<string, unknown>> | undefined),
    (p) => [
      nonEmpty(p.sync_id) ? `sync:${nonEmpty(p.sync_id)}` : '',
      `id:${p.store_id}:${p.id}`,
    ],
    (prev, next) => normalizeProductRecord(prev as Product, next as Product) as Product & Record<string, unknown>,
  ) as unknown as Product[];

  const customers = mergeCollectionByTokens<Customer & Record<string, unknown>>(
    states.map((s) => s.customers as Array<Customer & Record<string, unknown>> | undefined),
    (c) => [
      nonEmpty(c.sync_id) ? `sync:${nonEmpty(c.sync_id)}` : '',
      `id:${c.store_id}:${c.id}`,
    ],
  ) as unknown as Customer[];

  const sales = mergeCollectionByTokens<Sale & Record<string, unknown>>(
    states.map((s) => s.sales as Array<Sale & Record<string, unknown>> | undefined),
    (s) => [
      nonEmpty(s.sync_id) ? `sync:${nonEmpty(s.sync_id)}` : '',
      nonEmpty(s.idempotency_key) ? `idem:${s.store_id}:${nonEmpty(s.idempotency_key)}` : '',
      `id:${s.store_id}:${s.id}`,
    ],
  ) as unknown as Sale[];

  const sale_items = mergeCollectionByTokens<SaleItem & Record<string, unknown>>(
    states.map((s) => s.sale_items as Array<SaleItem & Record<string, unknown>> | undefined),
    (si) => [
      nonEmpty(si.sync_id) ? `sync:${nonEmpty(si.sync_id)}` : '',
      `item:${si.sale_id}:${si.product_id}:${si.id}`,
      `id:${si.id}`,
    ],
  ) as unknown as SaleItem[];

  const returns = mergeCollectionByTokens<ReturnItem & Record<string, unknown>>(
    states.map((s) => s.returns as Array<ReturnItem & Record<string, unknown>> | undefined),
    (r) => [
      nonEmpty(r.sync_id) ? `sync:${nonEmpty(r.sync_id)}` : '',
      `id:${r.store_id}:${r.id}`,
    ],
  ) as unknown as ReturnItem[];

  const subscription_packages = mergeCollectionByTokens<SubscriptionPackage & Record<string, unknown>>(
    states.map((s) => s.subscription_packages as Array<SubscriptionPackage & Record<string, unknown>> | undefined),
    (pkg) => [
      `id:${pkg.id}`,
      nonEmpty(pkg.name) ? `name:${nonEmpty(pkg.name)}` : '',
    ],
  ) as unknown as SubscriptionPackage[];

  const parked_sales = mergeCollectionByTokens<ParkedSale & Record<string, unknown>>(
    states.map((s) => s.parked_sales as Array<ParkedSale & Record<string, unknown>> | undefined),
    (ps) => [
      nonEmpty(ps.sync_id) ? `sync:${nonEmpty(ps.sync_id)}` : '',
      `parked:${ps.store_id}:${ps.id}`,
    ],
  ) as unknown as ParkedSale[];

  const expenses = mergeCollectionByTokens<Expense & Record<string, unknown>>(
    states.map((s) => s.expenses as Array<Expense & Record<string, unknown>> | undefined),
    (e) => [
      nonEmpty(e.sync_id) ? `sync:${nonEmpty(e.sync_id)}` : '',
      `id:${e.store_id}:${e.id}`,
    ],
  ) as unknown as Expense[];

  const customer_payments = mergeCollectionByTokens<CustomerPayment & Record<string, unknown>>(
    states.map((s) => s.customer_payments as Array<CustomerPayment & Record<string, unknown>> | undefined),
    (cp) => [
      nonEmpty(cp.sync_id) ? `sync:${nonEmpty(cp.sync_id)}` : '',
      nonEmpty(cp.receipt_number) ? `rcpt:${cp.store_id}:${nonEmpty(cp.receipt_number)}` : '',
      `id:${cp.store_id}:${cp.id}`,
    ],
  ) as unknown as CustomerPayment[];

  const customer_ledger = mergeCollectionByTokens<CustomerLedgerEntry & Record<string, unknown>>(
    states.map((s) => s.customer_ledger as Array<CustomerLedgerEntry & Record<string, unknown>> | undefined),
    (cl) => [
      nonEmpty(cl.sync_id) ? `sync:${nonEmpty(cl.sync_id)}` : '',
      `id:${cl.store_id}:${cl.id}`,
    ],
  ) as unknown as CustomerLedgerEntry[];

  const customer_payment_plans = mergeCollectionByTokens<CustomerPaymentPlan & Record<string, unknown>>(
    states.map((s) => s.customer_payment_plans as Array<CustomerPaymentPlan & Record<string, unknown>> | undefined),
    (pp) => [
      nonEmpty(pp.sync_id) ? `sync:${nonEmpty(pp.sync_id)}` : '',
      `id:${pp.store_id}:${pp.id}`,
    ],
  ) as unknown as CustomerPaymentPlan[];

  const customer_communications = mergeCollectionByTokens<CustomerCommunication & Record<string, unknown>>(
    states.map((s) => s.customer_communications as Array<CustomerCommunication & Record<string, unknown>> | undefined),
    (cc) => [
      nonEmpty(cc.sync_id) ? `sync:${nonEmpty(cc.sync_id)}` : '',
      `id:${cc.store_id}:${cc.id}`,
    ],
  ) as unknown as CustomerCommunication[];

  const customer_merge_records = mergeCollectionByTokens<CustomerMergeRecord & Record<string, unknown>>(
    states.map((s) => s.customer_merge_records as Array<CustomerMergeRecord & Record<string, unknown>> | undefined),
    (cm) => [
      nonEmpty(cm.sync_id) ? `sync:${nonEmpty(cm.sync_id)}` : '',
      `id:${cm.store_id}:${cm.id}`,
    ],
  ) as unknown as CustomerMergeRecord[];

  const drawer_shifts = mergeCollectionByTokens<DrawerShift & Record<string, unknown>>(
    states.map((s) => s.drawer_shifts as Array<DrawerShift & Record<string, unknown>> | undefined),
    (ds) => [
      nonEmpty(ds.sync_id) ? `sync:${nonEmpty(ds.sync_id)}` : '',
      `id:${ds.store_id}:${ds.id}`,
    ],
  ) as unknown as DrawerShift[];

  const quick_products = mergeCollectionByTokens<{ store_id: number; product_id: number; sync_id?: string } & Record<string, unknown>>(
    states.map((s) => s.quick_products as Array<{ store_id: number; product_id: number; sync_id?: string } & Record<string, unknown>> | undefined),
    (qp) => [
      nonEmpty(qp.sync_id) ? `sync:${nonEmpty(qp.sync_id)}` : '',
      `qp:${qp.store_id}:${qp.product_id}`,
    ],
  ) as unknown as Array<{ store_id: number; product_id: number; sync_id?: string }>;

  const share_outbox = mergeCollectionByTokens<ShareOutboxItem & Record<string, unknown>>(
    states.map((s) => s.share_outbox as Array<ShareOutboxItem & Record<string, unknown>> | undefined),
    (so) => [`outbox:${so.store_id}:${so.id}`],
  ) as unknown as ShareOutboxItem[];

  const store_notifications = mergeCollectionByTokens<StoreNotification & Record<string, unknown>>(
    states.map((s) => s.store_notifications as Array<StoreNotification & Record<string, unknown>> | undefined),
    (sn) => [
      nonEmpty(sn.cloud_id) ? `cloud:${nonEmpty(sn.cloud_id)}` : '',
      `id:${sn.store_id}:${sn.id}`,
    ],
  ) as unknown as StoreNotification[];

  const drawer_close_reports = mergeCollectionByTokens<DrawerCloseReportSnapshot & Record<string, unknown>>(
    states.map((s) => s.drawer_close_reports as Array<DrawerCloseReportSnapshot & Record<string, unknown>> | undefined),
    (dr) => [
      `shift:${dr.store_id}:${dr.shift_id}`,
      `id:${dr.store_id}:${dr.id}`,
    ],
  ) as unknown as DrawerCloseReportSnapshot[];

  return {
    users,
    products,
    customers,
    sales,
    sale_items,
    returns,
    subscription_packages,
    parked_sales,
    expenses,
    customer_payments,
    customer_ledger,
    customer_payment_plans,
    customer_communications,
    customer_merge_records,
    drawer_shifts,
    quick_products,
    share_outbox,
    store_notifications,
    drawer_close_reports,
  };
}

/**
 * Extracts a normalized BackupSnapshotInput from either our v2 DailyBackupFilePayload JSON
 * or a legacy backup JSON (`{ data: DatabaseState }` / raw DatabaseState).
 */
export function parseBackupJsonText(rawText: string, fallbackName = ''): {
  snapshot: BackupSnapshotInput;
  dailyPayload?: DailyBackupFilePayload;
} {
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  if (parsed && parsed.schema_version === 2 && parsed.database_snapshot && typeof parsed.database_snapshot === 'object') {
    const payload = parsed as unknown as DailyBackupFilePayload;
    return {
      dailyPayload: payload,
      snapshot: {
        state: payload.database_snapshot,
        date: payload.date,
        updatedAt: payload.updated_at || payload.created_at,
      },
    };
  }

  const candidateState = (parsed.data && typeof parsed.data === 'object'
    ? parsed.data
    : parsed) as Partial<DatabaseState>;

  const dateMatch = fallbackName.match(/(\d{4}-\d{2}-\d{2})/);
  const extractedDate =
    typeof parsed.date === 'string'
      ? parsed.date
      : typeof parsed.createdAt === 'string'
      ? parsed.createdAt.slice(0, 10)
      : dateMatch?.[1];

  return {
    snapshot: {
      state: candidateState,
      date: extractedDate,
      updatedAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : undefined,
    },
  };
}
