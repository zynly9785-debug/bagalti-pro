/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type { AccountingAuditWarning, OrphanOperationRecord } from '../types/index.ts';
import {
  LARGE_FINANCIAL_WARNING_ABS,
  MAX_VALID_FINANCIAL_ABS,
  runAccountingAuditChecks,
} from './accountingAudit.ts';

export const SUPPORTED_BACKUP_SCHEMA_VERSIONS = [1, 2, 3] as const;
export const CURRENT_BACKUP_SCHEMA_VERSION = 3 as const;

export const REQUIRED_BACKUP_COLLECTIONS = [
  'users',
  'products',
  'customers',
  'sales',
  'sale_items',
] as const;

export const ALL_BACKUP_COLLECTIONS: ReadonlyArray<keyof DatabaseState> = [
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
  'customer_credit_transactions',
  'customer_payment_plans',
  'customer_communications',
  'customer_merge_records',
  'drawer_shifts',
  'quick_products',
  'share_outbox',
  'store_notifications',
  'drawer_close_reports',
  'sync_tombstones',
];

const STORE_SCOPED_COLLECTIONS: ReadonlyArray<keyof DatabaseState> = [
  'products',
  'customers',
  'sales',
  'returns',
  'parked_sales',
  'expenses',
  'customer_payments',
  'customer_ledger',
  'customer_credit_transactions',
  'customer_payment_plans',
  'customer_communications',
  'customer_merge_records',
  'drawer_shifts',
  'quick_products',
  'share_outbox',
  'store_notifications',
  'drawer_close_reports',
  'sync_tombstones',
];

export interface BackupMetadata {
  schemaVersion: number | null;
  store_id: number | null;
  user_id: number | null;
  device_id: string | null;
  createdAt: string | null;
}

export interface BackupBalancesSummary {
  totalSalesAmount: number;
  totalSalesPaid: number;
  totalSalesRemaining: number;
  totalCustomerDebt: number;
  totalPaymentsAmount: number;
  totalExpensesAmount: number;
  totalReturnsAmount: number;
  totalInventoryQty: number;
}

export interface BackupCountsSummary {
  users: number;
  products: number;
  customers: number;
  sales: number;
  sale_items: number;
  returns: number;
  expenses: number;
  customer_payments: number;
  customer_ledger: number;
  customer_credit_transactions?: number;
  drawer_shifts: number;
  drawer_close_reports: number;
}

export interface VerifyBackupOptions {
  /** Reject if envelope or any store-scoped record belongs to a different store_id. */
  expectedStoreId?: number;
  /** Require store_id, user_id, and device_id metadata (defaults to false for legacy compatibility). */
  requireMetadata?: boolean;
  /** Require SHA-256 checksum to be present (always verified if present, regardless of this flag). */
  requireSha256?: boolean;
  /** Allow legacy backups without an explicit schemaVersion field (defaults to true). */
  allowLegacyWithoutSchemaVersion?: boolean;
  /** Treat deleted historical catalog products/archived shifts and legacy orphan refs/dates as warnings rather than rejecting a verified backup. */
  allowOrphanHistoricalRefs?: boolean;
  /** Run non-destructive accounting consistency checks (A-1..A-11) and return structured warnings. */
  includeAccountingAudit?: boolean;
  /** Keep first quick_products row and warn instead of rejecting (used when restoring historical backups, never to bypass pre-upload gate). */
  allowDuplicateQuickProducts?: boolean;
}

export interface BackupStructureValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  error?: string;
  schemaVersion: number | null;
  metadata: BackupMetadata;
  sha256Provided: string | null;
  state?: DatabaseState;
  counts?: BackupCountsSummary;
  balances?: BackupBalancesSummary;
  orphanOperations?: OrphanOperationRecord[];
  accountingWarnings?: AccountingAuditWarning[];
}

export interface BackupIntegrityReport extends BackupStructureValidationResult {
  sha256Computed: string | null;
  sha256Verified: boolean;
}

export interface IntegrityBackupEnvelope {
  app: 'بقالتي برو';
  schemaVersion: typeof CURRENT_BACKUP_SCHEMA_VERSION;
  store_id: number;
  user_id: number;
  device_id: string;
  createdAt: string;
  credentialsExcluded: true;
  sha256: string;
  counts: BackupCountsSummary;
  balances: BackupBalancesSummary;
  data: DatabaseState;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parsePositiveInt(value: unknown): number | null {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isInteger(num) || num <= 0) return null;
  return num;
}

function normalizeArabicDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0));
}

function stripBidiMarks(input: string): string {
  return input.replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
}

function parseClockTimePart(rawTime: string): { hh: number; mm: number; ss: number } | null {
  const cleaned = stripBidiMarks(normalizeArabicDigits(rawTime)).trim();
  const match = cleaned.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*(AM|PM|ص|م|صباحاً|صباحا|مساءً|مساء))?$/i);
  if (!match) return null;
  let hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = Number(match[3] || 0);
  const mer = (match[4] || '').toLowerCase();
  if (mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
  if (mer === 'pm' || mer === 'م' || mer === 'مساءً' || mer === 'مساء') {
    if (hh >= 1 && hh <= 11) hh += 12;
  } else if (mer === 'am' || mer === 'ص' || mer === 'صباحاً' || mer === 'صباحا') {
    if (hh === 12) hh = 0;
  }
  if (hh < 0 || hh > 23) return null;
  return { hh, mm, ss };
}

export function isLocalizedTimeOnlyString(value: string): boolean {
  return parseClockTimePart(value) !== null;
}

/**
 * Coerces legacy localized timestamps (ar-YE, Arabic-Indic digits, ص/م, time-only) into ISO 8601 UTC strings.
 * Returns null if the string cannot be interpreted safely as a time/date.
 */
export function coerceLegacyTimeString(value: unknown, fallbackDate = '1970-01-01'): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = stripBidiMarks(normalizeArabicDigits(value))
    .replace(/،/g, ' ')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;

  const timeOnly = parseClockTimePart(cleaned);
  if (timeOnly) {
    const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(fallbackDate) ? fallbackDate : '1970-01-01';
    const hh = String(timeOnly.hh).padStart(2, '0');
    const mm = String(timeOnly.mm).padStart(2, '0');
    const ss = String(timeOnly.ss).padStart(2, '0');
    const d = new Date(`${baseDate}T${hh}:${mm}:${ss}.000Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  // DD/MM/YYYY [time]
  const dmyTime = cleaned.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:[T\s]+(.+))?$/);
  if (dmyTime) {
    const [, dStr, mStr, yStr, rest] = dmyTime;
    const dNum = Number(dStr);
    const mNum = Number(mStr);
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      const datePart = `${yStr}-${mStr.padStart(2, '0')}-${dStr.padStart(2, '0')}`;
      if (!rest) {
        const parsed = Date.parse(`${datePart}T00:00:00Z`);
        return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
      }
      const clock = parseClockTimePart(rest);
      if (clock) {
        const hh = String(clock.hh).padStart(2, '0');
        const mm = String(clock.mm).padStart(2, '0');
        const ss = String(clock.ss).padStart(2, '0');
        const parsed = Date.parse(`${datePart}T${hh}:${mm}:${ss}.000Z`);
        return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
      }
    }
  }

  // YYYY/MM/DD [localized time with ص/م/AM/PM]
  const ymdTime = cleaned.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:[T\s]+(.+))?$/);
  if (ymdTime && ymdTime[4]) {
    const [, yStr, mStr, dStr, rest] = ymdTime;
    const clock = parseClockTimePart(rest);
    if (clock) {
      const datePart = `${yStr}-${mStr.padStart(2, '0')}-${dStr.padStart(2, '0')}`;
      const hh = String(clock.hh).padStart(2, '0');
      const mm = String(clock.mm).padStart(2, '0');
      const ss = String(clock.ss).padStart(2, '0');
      const parsed = Date.parse(`${datePart}T${hh}:${mm}:${ss}.000Z`);
      return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
    }
  }

  return null;
}

export function normalizeBackupDateString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value !== 'string') return null;
  const raw = stripBidiMarks(normalizeArabicDigits(value)).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const parsed = Date.parse(`${raw}T00:00:00Z`);
    return Number.isFinite(parsed) ? raw : null;
  }
  // YYYY/MM/DD or YYYY-MM-DD HH:mm(:ss)
  const ymdSlash = raw.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:[T\s]+(.+))?$/);
  if (ymdSlash) {
    const [, y, m, d, rest] = ymdSlash;
    const datePart = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    if (rest) {
      const coercedClock = parseClockTimePart(rest);
      if (coercedClock) {
        const hh = String(coercedClock.hh).padStart(2, '0');
        const mm = String(coercedClock.mm).padStart(2, '0');
        const ss = String(coercedClock.ss).padStart(2, '0');
        const parsedClock = Date.parse(`${datePart}T${hh}:${mm}:${ss}.000Z`);
        if (Number.isFinite(parsedClock)) return new Date(parsedClock).toISOString();
      }
    }
    const candidate = rest ? `${datePart}T${rest.trim().replace(/^(\d):/, '0$1:')}` : `${datePart}T00:00:00Z`;
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed)) return rest ? new Date(parsed).toISOString() : datePart;
  }
  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = raw.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (dmy) {
    const [, d, m, y] = dmy;
    const numD = Number(d);
    const numM = Number(m);
    if (numM >= 1 && numM <= 12 && numD >= 1 && numD <= 31) {
      const datePart = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
      const parsed = Date.parse(`${datePart}T00:00:00Z`);
      if (Number.isFinite(parsed)) return datePart;
    }
  }
  const coerced = coerceLegacyTimeString(raw);
  if (coerced && !isLocalizedTimeOnlyString(raw)) return coerced;
  const isoCandidate = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const parsed = Date.parse(isoCandidate);
  if (Number.isFinite(parsed)) {
    return raw;
  }
  return null;
}

function isValidDateString(value: unknown): boolean {
  return normalizeBackupDateString(value) !== null;
}

/** Recursively produces deterministic JSON string with sorted keys so SHA-256 is order-independent. */
export function canonicalizeForChecksum(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForChecksum(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeForChecksum(obj[key])}`).join(',')}}`;
}

/** Computes lowercase hex SHA-256 digest using Web Crypto SubtleCrypto. */
export async function computeSha256Hex(input: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error('تعذر حساب بصمة SHA-256 لأن واجهة Web Crypto غير متوفرة في هذا الجهاز.');
  }
  const bytes = new TextEncoder().encode(input);
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function extractBackupState(raw: unknown): {
  envelope: Record<string, unknown> | null;
  candidate: Record<string, unknown> | null;
  sha256Provided: string | null;
} {
  if (!isPlainObject(raw)) {
    return { envelope: null, candidate: null, sha256Provided: null };
  }
  const envelope = raw;
  const integrityObj = isPlainObject(envelope.integrity) ? envelope.integrity : null;
  const rawSha = envelope.sha256 ?? envelope.checksum ?? integrityObj?.sha256 ?? null;
  const sha256Provided =
    typeof rawSha === 'string' && rawSha.trim() !== ''
      ? rawSha.trim().replace(/^sha256:/i, '').toLowerCase()
      : null;

  const candidate = isPlainObject(envelope.latestSnapshot) && isPlainObject(envelope.latestSnapshot.state)
    ? envelope.latestSnapshot.state
    : isPlainObject(envelope.data)
      ? envelope.data
      : envelope;

  return { envelope, candidate, sha256Provided };
}

export function computeBackupCounts(state: Partial<DatabaseState>): BackupCountsSummary {
  const len = (key: keyof DatabaseState) => (Array.isArray(state[key]) ? state[key]!.length : 0);
  return {
    users: len('users'),
    products: len('products'),
    customers: len('customers'),
    sales: len('sales'),
    sale_items: len('sale_items'),
    returns: len('returns'),
    expenses: len('expenses'),
    customer_payments: len('customer_payments'),
    customer_ledger: len('customer_ledger'),
    customer_credit_transactions: len('customer_credit_transactions'),
    drawer_shifts: len('drawer_shifts'),
    drawer_close_reports: len('drawer_close_reports'),
  };
}

export function computeBackupBalances(state: Partial<DatabaseState>): BackupBalancesSummary {
  const sum = <T>(rows: T[] | undefined, pick: (row: T) => number): number =>
    roundMoney((rows || []).reduce((acc, row) => acc + (Number.isFinite(pick(row)) ? pick(row) : 0), 0));

  return {
    totalSalesAmount: sum(state.sales, (s) => Number(s.total_amount || 0)),
    totalSalesPaid: sum(state.sales, (s) => Number(s.paid_amount || 0)),
    totalSalesRemaining: sum(state.sales, (s) => Number(s.remaining_amount || 0)),
    totalCustomerDebt: sum(state.customers, (c) => Number(c.total_debt || 0)),
    totalPaymentsAmount: sum(state.customer_payments, (p) => Number(p.amount || 0)),
    totalExpensesAmount: sum(state.expenses, (e) => Number(e.amount || 0)),
    totalReturnsAmount: sum(state.returns, (r) => Number(r.amount || 0)),
    totalInventoryQty: sum(state.products, (p) => Number(p.quantity || 0)),
  };
}

function validateNumberField(
  errors: string[],
  entity: string,
  rowIndex: number,
  field: string,
  value: unknown,
  options?: { allowNegative?: boolean; required?: boolean; warnings?: string[]; warnOnNegative?: boolean; skipAmountCap?: boolean },
): void {
  if (value === undefined || value === null) {
    if (options?.required) {
      errors.push(`حقل رقمي مطلوب مفقود في ${entity}[${rowIndex}].${field}.`);
    }
    return;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push(`قيمة رقمية غير صالحة في ${entity}[${rowIndex}].${field}.`);
    return;
  }
  if (!options?.skipAmountCap) {
    if (Math.abs(value) >= MAX_VALID_FINANCIAL_ABS) {
      errors.push(`قيمة رقمية متضخمة غير منطقية (>= 1,000,000,000) في ${entity}[${rowIndex}].${field}.`);
      return;
    }
    if (Math.abs(value) >= LARGE_FINANCIAL_WARNING_ABS) {
      options?.warnings?.push(`تحذير رقمي: قيمة كبيرة (${value}) في ${entity}[${rowIndex}].${field} — تم قبولها للمراجعة.`);
    }
  }
  if (!options?.allowNegative && value < 0) {
    if (options?.warnOnNegative && options?.warnings) {
      options.warnings.push(`قيمة سالبة تاريخية (${value}) في ${entity}[${rowIndex}].${field} — حُفظت في سجل المراجعة دون حذف.`);
    } else {
      errors.push(`قيمة سالبة غير مسموح بها في ${entity}[${rowIndex}].${field}.`);
    }
  }
}

function validateDateField(
  errors: string[],
  entity: string,
  rowIndex: number,
  field: string,
  value: unknown,
  required = false,
  warnings?: string[],
  allowLocalizedFallback = false,
): void {
  if (value === undefined || value === null || value === '') {
    if (required) {
      errors.push(`تاريخ مطلوب مفقود في ${entity}[${rowIndex}].${field}.`);
    }
    return;
  }
  if (isValidDateString(value)) return;
  if (typeof value === 'string' && isLocalizedTimeOnlyString(value) && allowLocalizedFallback) {
    warnings?.push(`تم قبول وتحويل وقت محلي قديم في ${entity}[${rowIndex}].${field}.`);
    return;
  }
  if (allowLocalizedFallback && warnings) {
    warnings.push(`تم الاحتفاظ بقيمة تاريخ غير قياسية في ${entity}[${rowIndex}].${field}.`);
    return;
  }
  errors.push(`تنسيق تاريخ غير صالح في ${entity}[${rowIndex}].${field}.`);
}

function extractMetadata(envelope: Record<string, unknown>, candidate: Record<string, unknown>): BackupMetadata {
  const rawSchema = envelope.schemaVersion ?? envelope.schema_version ?? envelope.version ?? null;
  const schemaVersion =
    rawSchema === null || rawSchema === undefined
      ? null
      : typeof rawSchema === 'number' && Number.isFinite(rawSchema)
        ? rawSchema
        : NaN;

  const storeId = parsePositiveInt(envelope.store_id ?? envelope.storeId);
  const userId = parsePositiveInt(envelope.user_id ?? envelope.userId);
  const rawDeviceId = envelope.device_id ?? envelope.deviceId;
  const deviceId = typeof rawDeviceId === 'string' && rawDeviceId.trim() !== '' ? rawDeviceId.trim() : null;
  const rawCreatedAt = envelope.createdAt ?? envelope.created_at ?? envelope.lastSyncedAt ?? (isPlainObject(envelope.latestSnapshot) ? envelope.latestSnapshot.capturedAt : null);
  const createdAt = typeof rawCreatedAt === 'string' && rawCreatedAt.trim() !== '' ? rawCreatedAt.trim() : null;

  // For legacy backups lacking envelope store_id/user_id, do NOT invent fake metadata — leave null so strict checks catch it.
  void candidate;
  return { schemaVersion, store_id: storeId, user_id: userId, device_id: deviceId, createdAt };
}

/**
 * Synchronous structural, semantic, uniqueness, relational, and store-isolation validator.
 * Used both by validateBackupPayload() (legacy sync callers) and verifyBackupIntegrity() (async + SHA-256).
 */
export function validateBackupStructureSync(
  raw: unknown,
  options: VerifyBackupOptions = {},
): BackupStructureValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const emptyMeta: BackupMetadata = {
    schemaVersion: null,
    store_id: null,
    user_id: null,
    device_id: null,
    createdAt: null,
  };

  const { envelope, candidate, sha256Provided } = extractBackupState(raw);
  if (!envelope || !candidate) {
    const error = 'ملف النسخة الاحتياطية غير صالح أو تالف (بنية JSON غير سليمة).';
    return { valid: false, errors: [error], warnings, error, schemaVersion: null, metadata: emptyMeta, sha256Provided: null };
  }

  const metadata = extractMetadata(envelope, candidate);
  const allowLegacyWithoutSchema = options.allowLegacyWithoutSchemaVersion !== false;

  // 1) Schema version check
  if (metadata.schemaVersion === null) {
    if (!allowLegacyWithoutSchema) {
      errors.push('إصدار بنية النسخة الاحتياطية (schemaVersion) مفقود.');
    } else {
      warnings.push('النسخة الاحتياطية قديمة ولا تحتوي على حقل schemaVersion؛ تم قبولها بوضع التوافق.');
    }
  } else if (
    Number.isNaN(metadata.schemaVersion) ||
    !Number.isInteger(metadata.schemaVersion) ||
    !(SUPPORTED_BACKUP_SCHEMA_VERSIONS as readonly number[]).includes(metadata.schemaVersion)
  ) {
    errors.push(`إصدار النسخة الاحتياطية غير مدعوم (schemaVersion=${String(envelope.schemaVersion ?? envelope.version)}).`);
  }

  // 2) Required metadata check (mandatory for v2+ or when requireMetadata is true)
  const mustHaveMetadata = Boolean(options.requireMetadata) || (metadata.schemaVersion !== null && metadata.schemaVersion >= 2);
  if (mustHaveMetadata) {
    if (!metadata.store_id) errors.push('معرّف المتجر (store_id) مفقود أو غير صالح في بيانات النسخة الاحتياطية.');
    if (!metadata.user_id) errors.push('معرّف المستخدم (user_id) مفقود أو غير صالح في بيانات النسخة الاحتياطية.');
    if (!metadata.device_id) errors.push('معرّف الجهاز (device_id) مفقود أو غير صالح في بيانات النسخة الاحتياطية.');
  } else {
    if ((envelope.store_id !== undefined || envelope.storeId !== undefined) && !metadata.store_id) {
      errors.push('معرّف المتجر (store_id) غير صالح في النسخة الاحتياطية.');
    }
    if (!metadata.store_id) warnings.push('النسخة القديمة تفتقد store_id في الترويسة؛ سيتم التحقق من store_id داخل السجلات.');
    if (!metadata.user_id) warnings.push('النسخة القديمة تفتقد user_id في الترويسة.');
    if (!metadata.device_id) warnings.push('النسخة القديمة تفتقد device_id في الترويسة.');
  }

  if (metadata.createdAt && !isValidDateString(metadata.createdAt)) {
    errors.push('تاريخ إنشاء النسخة الاحتياطية (createdAt) غير صالح.');
  }

  // 3) Store isolation check on envelope header
  if (options.expectedStoreId !== undefined && metadata.store_id !== null && metadata.store_id !== options.expectedStoreId) {
    errors.push(`النسخة الاحتياطية تخص متجراً آخر (store_id=${metadata.store_id}) ولا تطابق المتجر الحالي (${options.expectedStoreId}).`);
  }

  // 4) Required collections & optional collection types
  let hasMissingRequired = false;
  for (const requiredKey of REQUIRED_BACKUP_COLLECTIONS) {
    if (!Array.isArray(candidate[requiredKey])) {
      errors.push(`النسخة الاحتياطية تفتقد جدولاً أساسياً (${requiredKey})؛ لم يتم تعديل بيانات المتجر.`);
      hasMissingRequired = true;
    }
  }
  for (const key of ALL_BACKUP_COLLECTIONS) {
    if (candidate[key] !== undefined && !Array.isArray(candidate[key])) {
      errors.push(`الجدول (${key}) داخل النسخة الاحتياطية ليس مصفوفة صالحة.`);
      hasMissingRequired = true;
    }
  }
  if (hasMissingRequired) {
    return {
      valid: false,
      errors,
      warnings,
      error: errors[0],
      schemaVersion: metadata.schemaVersion,
      metadata,
      sha256Provided,
    };
  }

  // 5) Check row shapes, duplicate IDs, store_id isolation, numbers, and dates
  const idSets: Record<string, Set<string>> = {};
  const recordStoreIds = new Set<number>();

  const checkRowArray = (
    collection: keyof DatabaseState,
    getId: (row: Record<string, unknown>) => string | null,
    isStoreScoped: boolean,
  ): Array<Record<string, unknown>> => {
    const rawList = (candidate[collection] as unknown[]) || [];
    const seen = new Set<string>();
    idSets[collection] = seen;
    const validRows: Array<Record<string, unknown>> = [];

    for (let i = 0; i < rawList.length; i += 1) {
      const item = rawList[i];
      if (!isPlainObject(item)) {
        errors.push(`سجل غير صالح في الجدول ${collection}[${i}].`);
        continue;
      }
      const id = getId(item);
      if (!id) {
        errors.push(`معرّف مفقود أو غير صالح في ${collection}[${i}].`);
      } else if (seen.has(id)) {
        if (options.allowDuplicateQuickProducts && collection === 'quick_products') {
          warnings.push(`اختصار صنف سريع مكرر (${id}) في quick_products — تم الاحتفاظ بالأول وتسجيل التكرار للمراجعة.`);
        } else {
          errors.push(`معرّف مكرر (${id}) في الجدول ${collection}.`);
        }
      } else {
        seen.add(id);
      }

      if (isStoreScoped) {
        const sid = parsePositiveInt(item.store_id);
        if (!sid) {
          errors.push(`معرّف المتجر store_id مفقود أو غير صالح في ${collection}[${i}].`);
        } else {
          recordStoreIds.add(sid);
          if (options.expectedStoreId !== undefined && sid !== options.expectedStoreId) {
            errors.push(`السجل ${collection}[${i}] يخص متجراً آخر (store_id=${sid}) ولا يطابق المتجر الحالي (${options.expectedStoreId}).`);
          } else if (metadata.store_id !== null && sid !== metadata.store_id) {
            errors.push(`السجل ${collection}[${i}] يخص متجراً مختلفاً (store_id=${sid}) عن ترويسة النسخة (${metadata.store_id}).`);
          }
        }
      }
      validRows.push(item);
    }
    return validRows;
  };

  const simpleId = (r: Record<string, unknown>) => {
    const v = r.id;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
    return null;
  };

  const users = checkRowArray('users', simpleId, false);
  const products = checkRowArray('products', simpleId, true);
  const customers = checkRowArray('customers', simpleId, true);
  const sales = checkRowArray('sales', simpleId, true);
  const saleItems = checkRowArray('sale_items', simpleId, false);
  const returns = checkRowArray('returns', simpleId, true);
  checkRowArray('subscription_packages', simpleId, false);
  const parkedSales = checkRowArray('parked_sales', simpleId, true);
  const expenses = checkRowArray('expenses', simpleId, true);
  const customerPayments = checkRowArray('customer_payments', simpleId, true);
  const customerLedger = checkRowArray('customer_ledger', simpleId, true);
  const customerCreditTxs = checkRowArray('customer_credit_transactions', simpleId, true);
  const customerPlans = checkRowArray('customer_payment_plans', simpleId, true);
  const customerComms = checkRowArray('customer_communications', simpleId, true);
  checkRowArray('customer_merge_records', simpleId, true);
  const drawerShifts = checkRowArray('drawer_shifts', simpleId, true);
  const quickProducts = checkRowArray(
    'quick_products',
    (r) => {
      const sid = parsePositiveInt(r.store_id);
      const pid = parsePositiveInt(r.product_id);
      return sid && pid ? `${sid}:${pid}` : null;
    },
    true,
  );
  checkRowArray('share_outbox', simpleId, true);
  checkRowArray('store_notifications', simpleId, true);
  const drawerCloseReports = checkRowArray('drawer_close_reports', simpleId, true);
  checkRowArray(
    'sync_tombstones',
    (r) => {
      const sid = parsePositiveInt(r.store_id);
      const ent = typeof r.entity === 'string' ? r.entity.trim() : '';
      const syncId = typeof r.sync_id === 'string' ? r.sync_id.trim() : '';
      return sid && ent && syncId ? `${sid}:${ent}:${syncId}` : null;
    },
    true,
  );

  // If no expectedStoreId was provided, warn or reject if multiple different stores are mixed inside one non-multi-store backup
  if (metadata.store_id === null && recordStoreIds.size > 1 && options.expectedStoreId !== undefined) {
    errors.push('النسخة الاحتياطية تحتوي على سجلات مختلطة لأكثر من متجر.');
  }

  // Validate numeric fields & dates
  users.forEach((u, i) => {
    validateDateField(errors, 'users', i, 'created_at', u.created_at, false, warnings, true);
    if (u.subscription_end !== undefined && u.subscription_end !== null) {
      validateNumberField(errors, 'users', i, 'subscription_end', u.subscription_end, { allowNegative: false, skipAmountCap: true });
    }
  });
  products.forEach((p, i) => {
    validateNumberField(errors, 'products', i, 'cost_price', p.cost_price, { allowNegative: false, required: true, warnings });
    validateNumberField(errors, 'products', i, 'sale_price', p.sale_price, { allowNegative: false, required: true, warnings });
    validateNumberField(errors, 'products', i, 'quantity', p.quantity, { allowNegative: true, required: true, warnings });
    validateNumberField(errors, 'products', i, 'min_stock', p.min_stock, { allowNegative: false });
    validateDateField(errors, 'products', i, 'expiry_date', p.expiry_date, false, warnings, true);
  });
  customers.forEach((c, i) => {
    validateNumberField(errors, 'customers', i, 'total_debt', c.total_debt, { allowNegative: true, required: true, warnings });
    validateNumberField(errors, 'customers', i, 'opening_balance', c.opening_balance, { allowNegative: true });
    validateNumberField(errors, 'customers', i, 'credit_limit', c.credit_limit, { allowNegative: false });
    validateDateField(errors, 'customers', i, 'next_due_at', c.next_due_at, false, warnings, true);
  });
  const tolerant = Boolean(options.allowOrphanHistoricalRefs);
  sales.forEach((s, i) => {
    validateNumberField(errors, 'sales', i, 'total_amount', s.total_amount, { allowNegative: false, required: true, warnings });
    validateNumberField(errors, 'sales', i, 'paid_amount', s.paid_amount, { allowNegative: false, required: true, warnings });
    validateNumberField(errors, 'sales', i, 'remaining_amount', s.remaining_amount, { allowNegative: false, required: true, warnings });
    validateNumberField(errors, 'sales', i, 'discount_amount', s.discount_amount, { allowNegative: false, warnings });
    validateDateField(errors, 'sales', i, 'created_at', s.created_at, true, warnings, tolerant);
  });
  saleItems.forEach((it, i) => {
    validateNumberField(errors, 'sale_items', i, 'qty', it.qty, { allowNegative: false, required: true, warnings, warnOnNegative: tolerant });
    validateNumberField(errors, 'sale_items', i, 'price', it.price, { allowNegative: false, required: true, warnings });
  });
  returns.forEach((r, i) => {
    validateNumberField(errors, 'returns', i, 'qty', r.qty, { allowNegative: false, required: true });
    validateNumberField(errors, 'returns', i, 'amount', r.amount, { allowNegative: false, required: true, warnings });
    validateDateField(errors, 'returns', i, 'created_at', r.created_at, false, warnings, true);
  });
  expenses.forEach((e, i) => {
    validateNumberField(errors, 'expenses', i, 'amount', e.amount, { allowNegative: false, required: true, warnings });
    validateDateField(errors, 'expenses', i, 'date', e.date, false, warnings, true);
    validateDateField(errors, 'expenses', i, 'created_at', e.created_at, false, warnings, true);
  });
  customerPayments.forEach((p, i) => {
    validateNumberField(errors, 'customer_payments', i, 'amount', p.amount, { allowNegative: false, required: true, warnings });
    validateDateField(errors, 'customer_payments', i, 'created_at', p.created_at, false, warnings, true);
  });
  customerLedger.forEach((l, i) => {
    validateNumberField(errors, 'customer_ledger', i, 'debit', l.debit, { allowNegative: false, warnings });
    validateNumberField(errors, 'customer_ledger', i, 'credit', l.credit, { allowNegative: false, warnings });
    validateDateField(errors, 'customer_ledger', i, 'date', l.date, false, warnings, true);
  });
  customers.forEach((c, i) => {
    if (c.credit_balance !== undefined && c.credit_balance !== null) {
      validateNumberField(errors, 'customers', i, 'credit_balance', c.credit_balance, { allowNegative: false, warnings });
    }
  });
  const seenCreditTxKeys = new Set<string>();
  customerCreditTxs.forEach((tx, i) => {
    validateNumberField(errors, 'customer_credit_transactions', i, 'amount', tx.amount, { allowNegative: false, required: true, warnings });
    validateNumberField(errors, 'customer_credit_transactions', i, 'balance_before', tx.balance_before, { allowNegative: false, warnings });
    validateNumberField(errors, 'customer_credit_transactions', i, 'balance_after', tx.balance_after, { allowNegative: false, warnings });
    validateDateField(errors, 'customer_credit_transactions', i, 'created_at', tx.created_at, false, warnings, true);
    const idemp = tx.idempotency_key !== undefined && tx.idempotency_key !== null ? String(tx.idempotency_key).trim() : '';
    if (idemp) {
      const k = `${String(tx.store_id ?? '')}:${idemp}`;
      if (seenCreditTxKeys.has(k)) {
        errors.push(`تكرار في حركة الرصيد الدائن customer_credit_transactions[${i}] لنفس المفتاح (${idemp}).`);
      } else {
        seenCreditTxKeys.add(k);
      }
    }
  });
  drawerShifts.forEach((sh, i) => {
    validateNumberField(errors, 'drawer_shifts', i, 'opening_amount', sh.opening_amount, { allowNegative: false });
    validateNumberField(errors, 'drawer_shifts', i, 'closing_amount', sh.closing_amount, { allowNegative: false });
    validateDateField(errors, 'drawer_shifts', i, 'opening_at', sh.opening_at, false, warnings, true);
    validateDateField(errors, 'drawer_shifts', i, 'closing_at', sh.closing_at, false, warnings, true);
  });
  parkedSales.forEach((ps, i) => {
    validateDateField(errors, 'parked_sales', i, 'created_at', ps.created_at, false, warnings, true);
  });
  void STORE_SCOPED_COLLECTIONS;

  // 6) Referential integrity checks
  const saleIds = idSets.sales;
  const productIds = idSets.products;
  const customerIds = idSets.customers;
  const shiftIds = idSets.drawer_shifts;

  const orphanOperations: OrphanOperationRecord[] = [];
  const auditDetectedAt = new Date().toISOString();
  const handleBrokenRef = (
    entity: string,
    index: number,
    row: Record<string, unknown>,
    reasonMsg: string,
    reasonCode: string,
  ) => {
    if (options.allowOrphanHistoricalRefs) {
      warnings.push(reasonMsg);
      orphanOperations.push({
        id: `orphan:${entity}:${reasonCode}:${String(row.id ?? index)}`,
        entity,
        record_id: String(row.id ?? index),
        reason: reasonCode,
        severity: 'warning',
        detected_at: auditDetectedAt,
        snapshot: { ...row },
      });
    } else {
      errors.push(reasonMsg);
    }
  };

  saleItems.forEach((it, i) => {
    const saleId = it.sale_id;
    if (saleId === undefined || saleId === null || !saleIds.has(String(saleId))) {
      handleBrokenRef(
        'sale_items',
        i,
        it,
        `علاقة مكسورة: عنصر البيع sale_items[${i}] يشير إلى فاتورة غير موجودة (sale_id=${String(saleId)}).`,
        `missing_sale_${String(saleId)}`,
      );
    }
    const productId = parsePositiveInt(it.product_id);
    if (productId !== null && !productIds.has(String(productId))) {
      const hasCustomName = typeof it.product_name === 'string' && it.product_name.trim() !== '';
      if (options.allowOrphanHistoricalRefs || hasCustomName) {
        warnings.push(`عنصر بيع تاريخي sale_items[${i}] يشير إلى صنف محذوف (product_id=${productId}).`);
      } else {
        errors.push(`علاقة مكسورة: عنصر البيع sale_items[${i}] يشير إلى صنف غير موجود (product_id=${productId}).`);
      }
    }
  });

  sales.forEach((s, i) => {
    if (s.customer_id !== undefined && s.customer_id !== null && !customerIds.has(String(s.customer_id))) {
      handleBrokenRef(
        'sales',
        i,
        s,
        `علاقة مكسورة: الفاتورة sales[${i}] تشير إلى عميل غير موجود (customer_id=${String(s.customer_id)}).`,
        `missing_customer_${String(s.customer_id)}`,
      );
    }
  });

  returns.forEach((r, i) => {
    if (r.sale_id !== undefined && r.sale_id !== null && !saleIds.has(String(r.sale_id))) {
      handleBrokenRef(
        'returns',
        i,
        r,
        `علاقة مكسورة: المرتجع returns[${i}] يشير إلى فاتورة غير موجودة (sale_id=${String(r.sale_id)}).`,
        `missing_sale_${String(r.sale_id)}`,
      );
    }
    if (r.customer_id !== undefined && r.customer_id !== null && !customerIds.has(String(r.customer_id))) {
      handleBrokenRef(
        'returns',
        i,
        r,
        `علاقة مكسورة: المرتجع returns[${i}] يشير إلى عميل غير موجود (customer_id=${String(r.customer_id)}).`,
        `missing_customer_${String(r.customer_id)}`,
      );
    }
  });

  customerPayments.forEach((p, i) => {
    if (p.customer_id === undefined || p.customer_id === null || !customerIds.has(String(p.customer_id))) {
      handleBrokenRef(
        'customer_payments',
        i,
        p,
        `علاقة مكسورة: سند القبض customer_payments[${i}] يشير إلى عميل غير موجود (customer_id=${String(p.customer_id)}).`,
        `missing_customer_${String(p.customer_id)}`,
      );
    }
  });

  customerLedger.forEach((l, i) => {
    if (l.customer_id === undefined || l.customer_id === null || !customerIds.has(String(l.customer_id))) {
      handleBrokenRef(
        'customer_ledger',
        i,
        l,
        `علاقة مكسورة: القيد المحاسبي customer_ledger[${i}] يشير إلى عميل غير موجود (customer_id=${String(l.customer_id)}).`,
        `missing_customer_${String(l.customer_id)}`,
      );
    }
  });

  customerCreditTxs.forEach((tx, i) => {
    if (tx.customer_id === undefined || tx.customer_id === null || !customerIds.has(String(tx.customer_id))) {
      handleBrokenRef(
        'customer_credit_transactions',
        i,
        tx,
        `علاقة مكسورة: حركة الرصيد الدائن customer_credit_transactions[${i}] تشير إلى عميل غير موجود (customer_id=${String(tx.customer_id)}).`,
        `missing_customer_${String(tx.customer_id)}`,
      );
    }
  });

  customerPlans.forEach((pl, i) => {
    if (pl.customer_id === undefined || pl.customer_id === null || !customerIds.has(String(pl.customer_id))) {
      handleBrokenRef(
        'customer_payment_plans',
        i,
        pl,
        `علاقة مكسورة: خطة السداد customer_payment_plans[${i}] تشير إلى عميل غير موجود (customer_id=${String(pl.customer_id)}).`,
        `missing_customer_${String(pl.customer_id)}`,
      );
    }
  });

  customerComms.forEach((cm, i) => {
    if (cm.customer_id === undefined || cm.customer_id === null || !customerIds.has(String(cm.customer_id))) {
      handleBrokenRef(
        'customer_communications',
        i,
        cm,
        `علاقة مكسورة: سجل التواصل customer_communications[${i}] يشير إلى عميل غير موجود (customer_id=${String(cm.customer_id)}).`,
        `missing_customer_${String(cm.customer_id)}`,
      );
    }
  });

  quickProducts.forEach((qp, i) => {
    if (qp.product_id === undefined || qp.product_id === null || !productIds.has(String(qp.product_id))) {
      if (options.allowOrphanHistoricalRefs) {
        warnings.push(`الصنف السريع quick_products[${i}] يشير إلى صنف محذوف (product_id=${String(qp.product_id)}).`);
      } else {
        errors.push(`علاقة مكسورة: الصنف السريع quick_products[${i}] يشير إلى صنف غير موجود (product_id=${String(qp.product_id)}).`);
      }
    }
  });

  drawerCloseReports.forEach((rep, i) => {
    if (rep.shift_id !== undefined && rep.shift_id !== null && !shiftIds.has(String(rep.shift_id))) {
      if (options.allowOrphanHistoricalRefs) {
        warnings.push(`تقرير إغلاق الدرج drawer_close_reports[${i}] يشير إلى وردية مؤرشفة (shift_id=${String(rep.shift_id)}).`);
      } else {
        errors.push(`علاقة مكسورة: تقرير إغلاق الدرج drawer_close_reports[${i}] يشير إلى وردية غير موجودة (shift_id=${String(rep.shift_id)}).`);
      }
    }
  });

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      warnings,
      error: errors[0],
      schemaVersion: metadata.schemaVersion,
      metadata,
      sha256Provided,
    };
  }

  const typedState = candidate as unknown as DatabaseState;
  let accountingWarnings: AccountingAuditWarning[] = [];
  if (options.includeAccountingAudit || options.allowOrphanHistoricalRefs) {
    const auditResult = runAccountingAuditChecks(typedState, { nowIso: auditDetectedAt });
    accountingWarnings = auditResult.warnings;
    for (const w of auditResult.warnings) {
      warnings.push(`[${w.code}] ${w.messageAr}`);
    }
    const existingOrphanIds = new Set(orphanOperations.map((o) => o.id));
    for (const op of auditResult.orphanOperations) {
      if (!existingOrphanIds.has(op.id)) {
        orphanOperations.push(op);
        existingOrphanIds.add(op.id);
      }
    }
  }
  return {
    valid: true,
    errors: [],
    warnings,
    schemaVersion: metadata.schemaVersion,
    metadata,
    sha256Provided,
    state: typedState,
    counts: computeBackupCounts(typedState),
    balances: computeBackupBalances(typedState),
    orphanOperations,
    accountingWarnings,
  };
}

/**
 * Full async backup verification including SHA-256 checksum verification over canonicalized state payload.
 */
export async function verifyBackupIntegrity(
  raw: unknown,
  options: VerifyBackupOptions = {},
): Promise<BackupIntegrityReport> {
  const structure = validateBackupStructureSync(raw, options);
  if (!structure.valid || !structure.state) {
    return {
      ...structure,
      sha256Computed: null,
      sha256Verified: false,
    };
  }

  const errors = [...structure.errors];
  const warnings = [...structure.warnings];
  let sha256Computed: string | null = null;
  let sha256Verified = false;

  try {
    sha256Computed = await computeSha256Hex(canonicalizeForChecksum(structure.state));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'تعذر حساب بصمة SHA-256.';
    errors.push(message);
    return {
      ...structure,
      valid: false,
      errors,
      warnings,
      error: errors[0],
      sha256Computed: null,
      sha256Verified: false,
    };
  }

  if (structure.sha256Provided) {
    if (!/^[a-f0-9]{64}$/.test(structure.sha256Provided)) {
      errors.push('تنسيق بصمة SHA-256 داخل النسخة الاحتياطية غير صالح.');
    } else if (structure.sha256Provided !== sha256Computed) {
      errors.push('فشل التحقق من بصمة SHA-256: النسخة الاحتياطية تالفة أو تم تعديل محتواها.');
    } else {
      sha256Verified = true;
    }
  } else if (options.requireSha256) {
    errors.push('بصمة SHA-256 مفقودة من ملف النسخة الاحتياطية.');
  } else {
    warnings.push('النسخة الاحتياطية القديمة لا تحتوي على بصمة SHA-256؛ تم حساب بصمتها محلياً عند الاستيراد.');
  }

  if (errors.length > 0) {
    return {
      ...structure,
      valid: false,
      errors,
      warnings,
      error: errors[0],
      sha256Computed,
      sha256Verified,
    };
  }

  return {
    ...structure,
    valid: true,
    errors: [],
    warnings,
    sha256Computed,
    sha256Verified,
  };
}

/** Creates a signed integrity backup envelope (v2) with metadata, counts, balances, and deterministic SHA-256. */
export async function createIntegrityBackupEnvelope(params: {
  state: DatabaseState;
  store_id: number;
  user_id: number;
  device_id: string;
  createdAt?: string;
}): Promise<IntegrityBackupEnvelope> {
  if (!Number.isInteger(params.store_id) || params.store_id <= 0) {
    throw new Error('معرّف المتجر store_id غير صالح لإنشاء نسخة احتياطية.');
  }
  if (!Number.isInteger(params.user_id) || params.user_id <= 0) {
    throw new Error('معرّف المستخدم user_id غير صالح لإنشاء نسخة احتياطية.');
  }
  if (!params.device_id || !params.device_id.trim()) {
    throw new Error('معرّف الجهاز device_id مطلوب لإنشاء نسخة احتياطية.');
  }
  const cloned = JSON.parse(JSON.stringify(params.state)) as DatabaseState;
  // Never store plaintext password/pin_code inside backup files.
  cloned.users = (cloned.users || []).map((user) => ({
    ...user,
    password: '',
    pin_code: '',
  }));
  const sha256 = await computeSha256Hex(canonicalizeForChecksum(cloned));
  return {
    app: 'بقالتي برو',
    schemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
    store_id: params.store_id,
    user_id: params.user_id,
    device_id: params.device_id.trim(),
    createdAt: params.createdAt || new Date().toISOString(),
    credentialsExcluded: true,
    sha256,
    counts: computeBackupCounts(cloned),
    balances: computeBackupBalances(cloned),
    data: cloned,
  };
}

/** Verifies record counts, relationships, and financial balances right after applying a restore. */
export function normalizeLegacyCreditBalanceState(state: DatabaseState): DatabaseState {
  const customers = (state.customers || []).map((c) => ({
    ...c,
    credit_balance: Number.isFinite(Number(c.credit_balance)) && Number(c.credit_balance) > 0 ? Number(c.credit_balance) : 0,
  }));
  const customer_credit_transactions = Array.isArray(state.customer_credit_transactions) ? state.customer_credit_transactions : [];
  return { ...state, customers, customer_credit_transactions };
}

export function verifyPostRestoreState(
  restoredState: DatabaseState,
  expected: Pick<BackupIntegrityReport, 'counts' | 'balances'>,
  expectedStoreId?: number,
  options?: { allowOrphanHistoricalRefs?: boolean; allowDuplicateQuickProducts?: boolean },
): { valid: boolean; errors: string[]; warnings: string[]; orphanOperations: OrphanOperationRecord[]; accountingWarnings: AccountingAuditWarning[] } {
  const errors: string[] = [];
  const check = validateBackupStructureSync(restoredState, {
    expectedStoreId,
    allowLegacyWithoutSchemaVersion: true,
    allowOrphanHistoricalRefs: options?.allowOrphanHistoricalRefs ?? false,
    allowDuplicateQuickProducts: options?.allowDuplicateQuickProducts ?? false,
    includeAccountingAudit: true,
  });
  if (!check.valid) {
    errors.push(...check.errors.map((err) => `فشل فحص العلاقات بعد الاستعادة: ${err}`));
  }

  const actualCounts = computeBackupCounts(restoredState);
  if (expected.counts) {
    for (const key of Object.keys(expected.counts) as Array<keyof BackupCountsSummary>) {
      if (actualCounts[key] !== expected.counts[key]) {
        errors.push(`اختلاف عدد السجلات بعد الاستعادة في ${key}: المتوقع ${expected.counts[key]} والفعلـي ${actualCounts[key]}.`);
      }
    }
  }

  const actualBalances = computeBackupBalances(restoredState);
  if (expected.balances) {
    for (const key of Object.keys(expected.balances) as Array<keyof BackupBalancesSummary>) {
      if (Math.abs(actualBalances[key] - expected.balances[key]) > 0.01) {
        errors.push(`اختلاف الرصيد بعد الاستعادة في ${key}: المتوقع ${expected.balances[key]} والفعلي ${actualBalances[key]}.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings: check.warnings,
    orphanOperations: check.orphanOperations || [],
    accountingWarnings: check.accountingWarnings || [],
  };
}

export interface SafeRestoreGateParams {
  rawPayload: unknown;
  expectedStoreId?: number;
  verifyOptions?: VerifyBackupOptions;
  getCurrentState: () => DatabaseState;
  mergeState: (currentState: DatabaseState, candidateState: DatabaseState) => DatabaseState;
  saveSafetySnapshot: (currentState: DatabaseState) => Promise<string>;
  applyAtomicRestore: (nextState: DatabaseState) => Promise<void> | void;
  rollbackAtomicRestore?: (previousState: DatabaseState) => Promise<void> | void;
  setWritesPaused?: (paused: boolean) => void;
  setSyncPaused?: (paused: boolean) => void;
}

export interface SafeRestoreGateResult {
  safetyFile: string;
  report: BackupIntegrityReport;
  counts: BackupCountsSummary;
  balances: BackupBalancesSummary;
}

/**
 * Safe Restore Gate:
 * 1) Validates backup integrity & SHA-256 BEFORE touching database or saving snapshots.
 * 2) Pauses writes and background sync during the restore window.
 * 3) Captures a pre-restore safety snapshot of the current database state.
 * 4) Applies merged state inside a single atomic transaction.
 * 5) Verifies post-restore counts, relationships, and financial balances.
 * 6) Rolls back cleanly to the pre-restore state on ANY error.
 */
export async function executeSafeRestore(params: SafeRestoreGateParams): Promise<SafeRestoreGateResult> {
  // Step 1: Validate BEFORE pausing or touching database.
  const report = await verifyBackupIntegrity(params.rawPayload, {
    ...params.verifyOptions,
    expectedStoreId: params.expectedStoreId ?? params.verifyOptions?.expectedStoreId,
  });
  if (!report.valid || !report.state || !report.counts || !report.balances) {
    throw new Error(report.error || 'تم رفض النسخة الاحتياطية لأنها غير صالحة أو تالفة.');
  }

  const currentSnapshot = JSON.parse(JSON.stringify(params.getCurrentState())) as DatabaseState;

  // Step 2: Pause background sync & normal writes during restore.
  params.setSyncPaused?.(true);
  params.setWritesPaused?.(true);
  let applyAttempted = false;
  try {
    // Step 3: Save safety backup of current state BEFORE mutating DB.
    const safetyFile = await params.saveSafetySnapshot(currentSnapshot);

    // Step 4: Merge while preserving local credentials.
    const merged = params.mergeState(currentSnapshot, report.state);

    // Step 5: Apply atomically inside one transaction.
    applyAttempted = true;
    await params.applyAtomicRestore(merged);

    // Step 6: Verify counts, relationships, and balances post-restore.
    const postCheck = verifyPostRestoreState(params.getCurrentState(), report, params.expectedStoreId, {
      allowOrphanHistoricalRefs: params.verifyOptions?.allowOrphanHistoricalRefs,
      allowDuplicateQuickProducts: params.verifyOptions?.allowDuplicateQuickProducts,
    });
    if (!postCheck.valid) {
      throw new Error(postCheck.errors[0] || 'فشل التحقق من سلامة البيانات بعد الاستعادة.');
    }

    return {
      safetyFile,
      report,
      counts: report.counts,
      balances: report.balances,
    };
  } catch (err) {
    if (applyAttempted) {
      try {
        if (params.rollbackAtomicRestore) {
          await params.rollbackAtomicRestore(currentSnapshot);
        } else {
          await params.applyAtomicRestore(currentSnapshot);
        }
      } catch {
        // Keep original failure error as primary signal.
      }
    }
    throw err instanceof Error ? err : new Error('فشلت عملية الاستعادة؛ تمت حماية البيانات السابقة.');
  } finally {
    params.setWritesPaused?.(false);
    params.setSyncPaused?.(false);
  }
}
