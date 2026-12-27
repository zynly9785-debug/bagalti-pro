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
  compressAndVerifyJsonBackup,
  decodeBackupPayloadToJson,
  isGzipFileName,
} from '../utils/backupCompression.ts';
import {
  buildDriveBackupFileName,
  computeSafeDriveRetentionPlan,
  DEFAULT_DRIVE_DAILY_RETAIN_COUNT,
  DEFAULT_DRIVE_FULL_CHECKPOINT_RETAIN_COUNT,
  DEFAULT_INCREMENTAL_CHAIN_MAX_LEN,
  extractDateKeyFromBackupName,
  inferBackupKindFromName,
  isSupportedDriveBackupFileName,
  normalizeDriveRetentionConfig,
  sanitizeDeviceTag,
} from '../utils/backupRetention.ts';
import {
  buildIncrementalDeltaEnvelope,
  isIncrementalBackupEnvelope,
  reconstructStateFromIncremental,
  type DriveIncrementalBackupEnvelope,
} from '../utils/backupIncremental.ts';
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
  type NativeAlternateStoreFolder,
  type NativeDriveFileInfo,
} from './googleDrivePlugin.ts';
import {
  applyConflictResolution,
  mergeDriveSnapshotsSafely,
  type DriveMergeResult,
} from './googleDriveMergeEngine.ts';

export const DRIVE_DAILY_FORMAT_VERSION = 2 as const;

const SAFE_STORE_PREF_KEYS: ReadonlyArray<keyof SharedPreferences> = [
  'dark_mode',
  'currency_symbol',
  'receipt_footer',
  'receipt_width_mm',
  'low_stock_alerts_enabled',
  'pos_allow_negative_stock',
  'pos_require_customer_for_credit',
  'pos_show_arabic_numbers',
  'pos_sound_enabled',
  'pos_quick_scan_enabled',
  'pos_default_payment',
  'sales_discount_limit_percent',
  'customer_default_credit_limit',
  'customer_default_payment_days',
  'customer_credit_warning_percent',
  'customer_block_credit_over_limit',
  'customer_auto_classification',
  'debt_reminder_days_before',
  'debt_reminder_days_after',
  'report_default_period',
  'inventory_allow_duplicate_barcode',
  'inventory_auto_generate_sku',
  'inventory_expiry_warning_days',
  'backup_auto_daily',
  'backup_retain_count',
  'sync_auto_enabled',
  'sync_wifi_only',
  'cloud_backup_frequency',
  'auto_lock_minutes',
  'barcode_source',
  'tax_registration_number',
  'vat_enabled',
  'vat_percent',
  'thermal_printer',
  'thermal_printer_address',
  'google_drive_retention_daily_count',
  'google_drive_retention_full_count',
  'store_preferences_sync_id',
  'store_preferences_updated_at',
];

export type DriveErrorKind =
  | 'offline'
  | 'auth_expired'
  | 'permission_denied'
  | 'api_disabled'
  | 'folder_missing'
  | 'file_missing'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'server_error'
  | 'integrity_failed'
  | 'store_mismatch'
  | 'not_connected'
  | 'web_unavailable'
  | 'no_backups'
  | 'cancelled'
  | 'unknown';

export class DriveUserError extends Error {
  readonly kind: DriveErrorKind;
  readonly devDetail?: string;

  constructor(kind: DriveErrorKind, userMessageAr: string, devDetail?: string) {
    super(userMessageAr);
    this.name = 'DriveUserError';
    this.kind = kind;
    this.devDetail = devDetail;
  }
}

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
  dataStartDate?: string;
  accountCreatedAt?: string;
  completenessStatus?: 'complete' | 'partial';
  completenessWarnings?: string[];
  storePreferences?: Partial<SharedPreferences>;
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
  lastErrorKind: DriveErrorKind | null;
  needsInteractiveAuth: boolean;
  lastFileId: string | null;
  lastFolderId: string | null;
  lastFileName: string | null;
  lastUploadAt: string | null;
  lastRestoreAt: string | null;
  lastFileCount: number;
  lastIntegrityResult: string | null;
  duplicateFolderCount: number;
  lastBackupMode: 'full' | 'incremental' | 'dedup_skipped' | null;
  totalUploadedBytes: number;
  totalRawBytes: number;
  totalSavedBytes: number;
  lastCompressionRatio: number;
  dedupSkippedCount: number;
  incrementalChainLen: number;
  retentionDailyCount: number;
  retentionFullCount: number;
  lastPrunedCount: number;
  storageQuotaWarning: boolean;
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
  dataStartDate: string | null;
  completenessStatus: 'complete' | 'partial';
  completenessWarnings: string[];
  backupMode?: 'full' | 'incremental' | 'dedup_skipped';
  compressed?: boolean;
  prettyRawBytes?: number;
  rawBytes?: number;
  savedBytes?: number;
  compressionRatioPercent?: number;
  prunedCount?: number;
}

export interface DriveRestoreCandidate {
  file: DriveBackupFileSummary;
  report: BackupIntegrityReport;
  lastDeviceSeq: number;
  operationsCount: number;
  updatedAt: string | null;
  dataStartDate: string | null;
  completenessStatus: 'complete' | 'partial';
  completenessWarnings: string[];
  hasStorePreferences: boolean;
  isFallback: boolean;
  skippedCorruptFiles: string[];
}

export interface DriveRestoreCatalogItem {
  file: DriveBackupFileSummary;
  status: 'valid' | 'corrupt' | 'store_mismatch';
  statusLabelAr: string;
  errorAr: string | null;
  updatedAt: string | null;
  dataStartDate: string | null;
  storeId: number | null;
  storeKey: string | null;
  lastDeviceSeq: number;
  operationsCount: number;
  completenessStatus: 'complete' | 'partial';
  completenessWarnings: string[];
  hasStorePreferences: boolean;
  isInitialHistoricalSnapshot: boolean;
  candidate: DriveRestoreCandidate | null;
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
  hasCloudAccountLinked?: () => boolean;
  isOnline?: () => boolean;
  now?: () => Date;
  loadCachedBaseState?: (storeKey: string) => DatabaseState | null;
  saveCachedBaseState?: (storeKey: string, state: DatabaseState) => void;
}

function getRawErrorCode(err: unknown): string {
  if (err instanceof DriveUserError) return err.kind;
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return '';
}

function containsTechnicalLeak(text: string): boolean {
  return /\bHTTP\s*\d{3}\b|\b(401|403|404|429|500|502|503)\b|Exception|Stack|TypeError|SyntaxError|JSON\.parse|ECONN|ENOTFOUND|NetworkError|fetch failed|at\s+\w+\s*\(/i.test(
    text,
  );
}

/**
 * Converts any plugin/network/validation error into a clean, pure Arabic user message.
 * Technical details, HTTP status codes, exception names, and stack traces are NEVER exposed to users.
 */
export function toUserArabicDriveError(
  err: unknown,
  context: 'connect' | 'upload' | 'list' | 'restore' | 'general' = 'general',
): DriveUserError {
  if (err instanceof DriveUserError) return err;

  const code = getRawErrorCode(err).toLowerCase();
  const rawMessage = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = rawMessage.toLowerCase();

  if (
    code === 'cancelled' ||
    code === 'canceled' ||
    lower.includes('cancel') ||
    lower.includes('إلغاء') ||
    lower.includes('تم رفض')
  ) {
    return new DriveUserError(
      'cancelled',
      context === 'restore'
        ? 'تم إلغاء اختيار الملف؛ بقيت بياناتك الحالية كما هي.'
        : 'تم إلغاء عملية ربط حساب Google Drive.',
      rawMessage,
    );
  }
  if (code === 'web_unavailable' || lower.includes('تطبيق أندرويد') || lower.includes('android')) {
    return new DriveUserError('web_unavailable', WEB_UNAVAILABLE_MESSAGE, rawMessage);
  }
  if (code === 'not_connected' || lower.includes('غير مرتبط')) {
    return new DriveUserError('not_connected', 'حساب Google Drive غير مرتبط حالياً. اربط حسابك أولاً.', rawMessage);
  }
  if (
    code === 'auth_expired' ||
    code === 'auth_failed' ||
    code === 'invalid_account' ||
    code === '401' ||
    lower.includes('انتهت صلاحية') ||
    lower.includes('401') ||
    lower.includes('unauthorized') ||
    lower.includes('token')
  ) {
    return new DriveUserError('auth_expired', 'انتهت صلاحية ربط حساب Google. يرجى إعادة الربط.', rawMessage);
  }
  if (code === 'permission_denied' || lower.includes('صلاحية')) {
    return new DriveUserError(
      'permission_denied',
      'لا توجد صلاحية للوصول إلى ملفات التطبيق في Google Drive. يرجى إعادة الربط والموافقة على الصلاحية.',
      rawMessage,
    );
  }
  if (code === 'api_disabled' || lower.includes('accessnotconfigured') || lower.includes('disabled')) {
    return new DriveUserError(
      'api_disabled',
      'خدمة النسخ الاحتياطي عبر Google Drive غير متاحة مؤقتاً. حاول مجدداً لاحقاً.',
      rawMessage,
    );
  }
  if (code === 'folder_missing' || lower.includes('مجلد النسخ')) {
    return new DriveUserError(
      'folder_missing',
      'تعذر الوصول إلى مجلد النسخ الاحتياطية في Google Drive. جارٍ إعادة البحث عن المجلد الصحيح.',
      rawMessage,
    );
  }
  if (code === 'file_missing' || lower.includes('file not found') || lower.includes('404')) {
    return new DriveUserError(
      'file_missing',
      'النسخة الاحتياطية المختارة غير متاحة في Google Drive أو تم حذفها.',
      rawMessage,
    );
  }
  if (code === 'quota_exceeded' || lower.includes('storagequotaexceeded') || lower.includes('quotaexceeded') || lower.includes('ممتلئة')) {
    return new DriveUserError(
      'quota_exceeded',
      'مساحة Google Drive ممتلئة ولا يمكن رفع نسخ جديدة حالياً. بياناتك المحلية محفوظة بالكامل؛ يرجى تفريغ مساحة أو تفعيل سياسة الاحتفاظ.',
      rawMessage,
    );
  }
  if (code === 'rate_limited' || lower.includes('429') || lower.includes('ratelimit')) {
    return new DriveUserError(
      'rate_limited',
      'تم إرسال طلبات كثيرة إلى Google Drive. يرجى الانتظار قليلاً ثم المحاولة مجدداً.',
      rawMessage,
    );
  }
  if (code === 'store_mismatch' || lower.includes('متجراً آخر') || lower.includes('متجر مختلف') || lower.includes('لا تخص متجرك')) {
    return new DriveUserError('store_mismatch', 'هذه النسخة لا تخص متجرك.', rawMessage);
  }
  if (code === 'integrity_failed' || lower.includes('sha-256') || lower.includes('envelope') || lower.includes('تالف')) {
    return new DriveUserError(
      'integrity_failed',
      context === 'upload'
        ? 'فشل التحقق من سلامة النسخة الاحتياطية أثناء الرفع. بياناتك المحلية محفوظة.'
        : 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.',
      rawMessage,
    );
  }
  if (
    code === 'offline' ||
    code === 'network_error' ||
    lower.includes('انترنت') ||
    lower.includes('إنترنت') ||
    lower.includes('الاتصال') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('offline')
  ) {
    return new DriveUserError(
      'offline',
      context === 'upload'
        ? 'لا يوجد اتصال مستقر بالإنترنت. تم الاحتفاظ ببياناتك محلياً وسيتم رفعها عند عودة الشبكة.'
        : 'تعذر الاتصال بحساب Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.',
      rawMessage,
    );
  }
  if (code === 'server_error' || lower.includes('500') || lower.includes('502') || lower.includes('503')) {
    return new DriveUserError(
      'server_error',
      'حدث تعذر مؤقت من خادم Google Drive. يرجى المحاولة مجدداً بعد قليل.',
      rawMessage,
    );
  }

  // If the message is already clean Arabic without any technical leakage, preserve it safely.
  const hasArabic = /[\u0600-\u06FF]/.test(rawMessage);
  if (hasArabic && rawMessage.trim().length > 0 && !containsTechnicalLeak(rawMessage)) {
    return new DriveUserError('unknown', rawMessage.trim(), rawMessage);
  }

  if (context === 'upload') {
    return new DriveUserError('unknown', 'فشل رفع النسخة الاحتياطية. بياناتك المحلية محفوظة.', rawMessage);
  }
  if (context === 'restore') {
    return new DriveUserError('unknown', 'تعذرت استعادة النسخة الاحتياطية؛ بقيت بياناتك الحالية آمنة.', rawMessage);
  }
  if (context === 'list') {
    return new DriveUserError('unknown', 'تعذر الاتصال بحساب Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.', rawMessage);
  }
  return new DriveUserError('unknown', 'تعذر إكمال العملية مع Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.', rawMessage);
}

export function buildStoreDriveKey(prefs: SharedPreferences): string {
  const cloudId = prefs.cloud_store_id?.trim();
  if (cloudId) {
    return `store_${cloudId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  }
  const localId = prefs.store_id || 1;
  return `store_local_${localId}`;
}

/**
 * Returns the primary store folder key plus safe alternate keys (e.g. store_local_1 <-> store_<cloud_id>)
 * so restore & folder resolution find existing backups created before or after cloud login.
 */
export function getCandidateStoreKeys(prefs: SharedPreferences): { primary: string; alternates: string[] } {
  const set = new Set<string>();
  const primary = prefs.google_drive_store_key?.trim() || buildStoreDriveKey(prefs);
  set.add(primary);

  const cloudKey = prefs.cloud_store_id?.trim()
    ? `store_${prefs.cloud_store_id.trim().replace(/[^a-zA-Z0-9_-]/g, '_')}`
    : null;
  if (cloudKey) set.add(cloudKey);

  const localId = prefs.store_id || 1;
  set.add(`store_local_${localId}`);
  if (prefs.google_drive_store_key?.trim() && buildStoreDriveKey(prefs) !== prefs.google_drive_store_key.trim()) {
    set.add(buildStoreDriveKey(prefs));
  }

  return {
    primary,
    alternates: Array.from(set).filter((k) => k !== primary),
  };
}

export function extractSafeStorePreferences(prefs: SharedPreferences): Partial<SharedPreferences> {
  const out: Partial<SharedPreferences> = {};
  for (const key of SAFE_STORE_PREF_KEYS) {
    const val = prefs[key];
    if (val !== undefined) {
      (out as Record<string, unknown>)[key] = val;
    }
  }
  return out;
}

export function ensureLocalDeviceId(
  prefs: SharedPreferences,
  savePrefs?: (p: Partial<SharedPreferences>) => void | Promise<void>,
): string {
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

function normalizeDateKey(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = Date.parse(trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T'));
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

export function assessHistoricalCompleteness(
  state: DatabaseState,
  prefs: SharedPreferences,
  storeId: number,
  options?: { hasCloudAccountLinked?: boolean },
): {
  dataStartDate: string | null;
  accountCreatedAt: string | null;
  completenessStatus: 'complete' | 'partial';
  completenessWarnings: string[];
} {
  const candidates: string[] = [];
  const pushDate = (raw: unknown) => {
    const key = normalizeDateKey(raw);
    if (key) candidates.push(key);
  };

  const storeUser = (state.users || []).find((u) => u.id === prefs.user_id || u.id === storeId);
  const accountCreatedAt = normalizeDateKey(storeUser?.created_at) || normalizeDateKey(storeUser?.subscription_start);
  if (accountCreatedAt) pushDate(accountCreatedAt);

  for (const s of (state.sales || []).filter((x) => x.store_id === storeId)) pushDate(s.created_at);
  for (const r of (state.returns || []).filter((x) => x.store_id === storeId)) pushDate(r.created_at);
  for (const e of (state.expenses || []).filter((x) => x.store_id === storeId)) {
    pushDate(e.date);
    pushDate(e.created_at);
  }
  for (const p of (state.customer_payments || []).filter((x) => x.store_id === storeId)) pushDate(p.created_at);
  for (const l of (state.customer_ledger || []).filter((x) => x.store_id === storeId)) pushDate(l.date);
  for (const c of (state.customers || []).filter((x) => x.store_id === storeId)) {
    pushDate(c.registered_at);
    pushDate(c.opening_balance_date);
  }
  for (const sh of (state.drawer_shifts || []).filter((x) => x.store_id === storeId)) pushDate(sh.opening_at);
  for (const rep of (state.drawer_close_reports || []).filter((x) => x.store_id === storeId)) pushDate(rep.opening_at);

  candidates.sort();
  const dataStartDate = candidates.length > 0 ? candidates[0] : null;
  const completenessWarnings: string[] = [];

  const cloudLinked = options?.hasCloudAccountLinked ?? Boolean(prefs.cloud_store_id);
  if (cloudLinked && !prefs.last_cloud_sync_at) {
    completenessWarnings.push('الحساب مرتبط بالسحابة لكن لم يتم تأكيد سحب كامل السجل السحابي قبل إنشاء هذه النسخة.');
  }

  return {
    dataStartDate,
    accountCreatedAt,
    completenessStatus: completenessWarnings.length > 0 ? 'partial' : 'complete',
    completenessWarnings,
  };
}

/** Builds a self-contained daily Drive backup envelope containing full historical state + safe store settings. */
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
  storePreferences?: Partial<SharedPreferences>;
  dataStartDate?: string | null;
  accountCreatedAt?: string | null;
  completenessStatus?: 'complete' | 'partial';
  completenessWarnings?: string[];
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
    dataStartDate: params.dataStartDate || undefined,
    accountCreatedAt: params.accountCreatedAt || undefined,
    completenessStatus: params.completenessStatus || 'complete',
    completenessWarnings: params.completenessWarnings?.length ? params.completenessWarnings : undefined,
    storePreferences: params.storePreferences && Object.keys(params.storePreferences).length > 0
      ? params.storePreferences
      : undefined,
  };

  const envelopeSha256 = await computeSha256Hex(canonicalizeForChecksum(withoutOuterHash));
  const envelope: DriveDailyBackupEnvelope = {
    ...withoutOuterHash,
    envelopeSha256,
  };
  const json = JSON.stringify(envelope);
  return { envelope, json, sha256: envelope.sha256 };
}

/** Verifies both inner backupIntegrity SHA-256/relations AND outer Drive envelopeSha256 when present. */
export async function verifyDriveEnvelopeIntegrity(
  raw: unknown,
  expectedStoreId: number,
  options?: { allowDuplicateQuickProducts?: boolean },
): Promise<
  BackupIntegrityReport & {
    lastDeviceSeq: number;
    operationsCount: number;
    updatedAt: string | null;
    dataStartDate: string | null;
    storeKey: string | null;
    completenessStatus: 'complete' | 'partial';
    completenessWarnings: string[];
    storePreferences: Partial<SharedPreferences> | null;
    isInitialHistoricalSnapshot: boolean;
    isStoreMismatch: boolean;
  }
> {
  const report = await verifyBackupIntegrity(raw, {
    expectedStoreId,
    requireMetadata: true,
    requireSha256: true,
    allowLegacyWithoutSchemaVersion: false,
    allowOrphanHistoricalRefs: true,
    includeAccountingAudit: true,
    allowDuplicateQuickProducts: Boolean(options?.allowDuplicateQuickProducts),
  });
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const lastDeviceSeq = Number.isFinite(Number(obj.lastDeviceSeq)) ? Number(obj.lastDeviceSeq) : 0;
  const operationsCount = Number.isFinite(Number(obj.operationsCount)) ? Number(obj.operationsCount) : 0;
  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : report.metadata.createdAt;
  const dataStartDate = typeof obj.dataStartDate === 'string' && obj.dataStartDate.trim() ? obj.dataStartDate.trim() : null;
  const storeKey = typeof obj.storeKey === 'string' && obj.storeKey.trim() ? obj.storeKey.trim() : null;
  const completenessStatus: 'complete' | 'partial' = obj.completenessStatus === 'partial' ? 'partial' : 'complete';
  const completenessWarnings = Array.isArray(obj.completenessWarnings)
    ? obj.completenessWarnings.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    : [];
  const storePreferences =
    obj.storePreferences && typeof obj.storePreferences === 'object' && !Array.isArray(obj.storePreferences)
      ? (obj.storePreferences as Partial<SharedPreferences>)
      : null;
  const isInitialHistoricalSnapshot = Boolean(obj.isInitialHistoricalSnapshot);

  const isStoreMismatch = report.errors.some(
    (e) => e.includes('متجراً آخر') || e.includes('متجراً مختلفاً') || e.includes('لا يطابق المتجر الحالي'),
  );

  if (report.valid && typeof obj.envelopeSha256 === 'string' && obj.envelopeSha256.trim()) {
    const { envelopeSha256: provided, ...rest } = obj;
    const computedOuter = await computeSha256Hex(canonicalizeForChecksum(rest));
    if (computedOuter.toLowerCase() !== provided.trim().toLowerCase()) {
      return {
        ...report,
        valid: false,
        sha256Verified: false,
        error: 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.',
        errors: ['النسخة الاحتياطية تالفة ولا يمكن استعادتها.'],
        lastDeviceSeq,
        operationsCount,
        updatedAt,
        dataStartDate,
        storeKey,
        completenessStatus,
        completenessWarnings,
        storePreferences,
        isInitialHistoricalSnapshot,
        isStoreMismatch: false,
      };
    }
  }

  return {
    ...report,
    error: isStoreMismatch
      ? 'هذه النسخة لا تخص متجرك.'
      : !report.valid
        ? (report.errors[0] || 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.')
        : report.error,
    lastDeviceSeq,
    operationsCount,
    updatedAt,
    dataStartDate,
    storeKey,
    completenessStatus,
    completenessWarnings,
    storePreferences,
    isInitialHistoricalSnapshot,
    isStoreMismatch,
  };
}

function mapDriveFileInfo(file: NativeDriveFileInfo, folderId?: string, fallbackStoreKey?: string): DriveBackupFileSummary {
  const dateKey = extractDateKeyFromBackupName(file.name) || file.name.replace(/\.json(\.gz)?$/i, '');
  const props = file.appProperties || {};
  const backupKind =
    props.backupKind === 'incremental' || props.backupKind === 'full'
      ? props.backupKind
      : inferBackupKindFromName(file.name);
  return {
    fileId: file.fileId,
    name: file.name,
    dateKey,
    sizeBytes: Number(file.sizeBytes || 0),
    backupKind,
    baseSnapshotFileName: props.baseSnapshotFileName || undefined,
    baseSnapshotId: props.baseSnapshotId || undefined,
    baseSnapshotSha256: props.baseSnapshotSha256 || undefined,
    chainIndex: props.chainIndex ? Number(props.chainIndex) : undefined,
    compressed: props.encoding === 'gzip' || isGzipFileName(file.name),
    rawBytes: props.rawBytes ? Number(props.rawBytes) : undefined,
    savedBytes: props.savedBytes ? Number(props.savedBytes) : undefined,
    modifiedTime: file.modifiedTime || '',
    sha256: props.sha256,
    lastDeviceSeq: props.lastDeviceSeq ? Number(props.lastDeviceSeq) : undefined,
    operationsCount: props.operationsCount ? Number(props.operationsCount) : undefined,
    storeKey: props.storeKey || fallbackStoreKey,
    storeId: props.storeId ? Number(props.storeId) : undefined,
    folderId,
    dataStartDate: props.dataStartDate || undefined,
    completenessStatus: props.completenessStatus === 'partial' ? 'partial' : 'complete',
    isInitialHistoricalSnapshot: props.isInitial === '1',
  };
}

function extractOnlySafeIncomingPreferences(raw: Partial<SharedPreferences> | null): Partial<SharedPreferences> {
  if (!raw) return {};
  const patch: Partial<SharedPreferences> = {};
  for (const key of SAFE_STORE_PREF_KEYS) {
    if (raw[key] !== undefined) {
      (patch as Record<string, unknown>)[key] = raw[key];
    }
  }
  return patch;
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
  let lastErrorKind: DriveErrorKind | null = null;
  let lastDuplicateFolderCount = 0;
  let lastKnownAlternateFolders: NativeAlternateStoreFolder[] = [];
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
      lastErrorKind,
      needsInteractiveAuth: false,
      lastFileId: prefs.google_drive_last_file_id || null,
      lastFolderId: prefs.google_drive_store_folder_id || null,
      lastFileName: prefs.google_drive_last_file_name || null,
      lastUploadAt: prefs.google_drive_last_upload_at || prefs.google_drive_last_sync_at || null,
      lastRestoreAt: prefs.google_drive_last_restore_at || null,
      lastFileCount: Number(prefs.google_drive_last_file_count || 0),
      lastIntegrityResult: prefs.google_drive_last_integrity_result || null,
      duplicateFolderCount: lastDuplicateFolderCount,
      lastBackupMode: prefs.google_drive_last_backup_mode || null,
      totalUploadedBytes: Number(prefs.google_drive_total_uploaded_bytes || 0),
      totalRawBytes: Number(prefs.google_drive_total_raw_bytes || 0),
      totalSavedBytes: Number(prefs.google_drive_total_saved_bytes || 0),
      lastCompressionRatio: Number(prefs.google_drive_last_compression_ratio || 0),
      dedupSkippedCount: Number(prefs.google_drive_dedup_skipped_count || 0),
      incrementalChainLen: Number(prefs.google_drive_incremental_chain_len || 0),
      retentionDailyCount: Number(prefs.google_drive_retention_daily_count || DEFAULT_DRIVE_DAILY_RETAIN_COUNT),
      retentionFullCount: Number(prefs.google_drive_retention_full_count || DEFAULT_DRIVE_FULL_CHECKPOINT_RETAIN_COUNT),
      lastPrunedCount: Number(prefs.google_drive_last_pruned_count || 0),
      storageQuotaWarning: Boolean(prefs.google_drive_storage_quota_warning),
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

  const recordFailure = async (err: unknown, context: 'connect' | 'upload' | 'list' | 'restore' | 'general') => {
    const userErr = toUserArabicDriveError(err, context);
    lastErrorKind = userErr.kind;
    if (userErr.devDetail) {
      console.warn(`[GoogleDrive:${context}]`, userErr.kind);
    }
    await deps.savePrefs({ google_drive_last_error: userErr.message });
    return userErr;
  };

  const ensureConnectedFolders = async (options?: { forceRefresh?: boolean }) => {
    const prefs = deps.getPrefs();
    const { primary: storeKey, alternates } = getCandidateStoreKeys(prefs);
    const folders = await plugin.ensureFolders({
      rootName: GOOGLE_DRIVE_ROOT_FOLDER,
      backupsName: GOOGLE_DRIVE_BACKUPS_FOLDER,
      storeKey,
      preferredStoreFolderId: options?.forceRefresh ? null : prefs.google_drive_store_folder_id || null,
      alternateStoreKeys: alternates,
      forceRefresh: Boolean(options?.forceRefresh),
    });
    lastDuplicateFolderCount = Number(folders.duplicateFolderCount || 0);
    lastKnownAlternateFolders = Array.isArray(folders.alternateStoreFolders)
      ? folders.alternateStoreFolders
      : [];
    const resolvedKey = folders.resolvedStoreKey || storeKey;
    await deps.savePrefs({
      google_drive_store_key: resolvedKey,
      google_drive_root_folder_id: folders.rootFolderId,
      google_drive_backups_folder_id: folders.backupsFolderId,
      google_drive_store_folder_id: folders.storeFolderId,
    });
    return {
      rootFolderId: folders.rootFolderId,
      backupsFolderId: folders.backupsFolderId,
      storeFolderId: folders.storeFolderId,
      storeKey: resolvedKey,
      alternateStoreFolders: lastKnownAlternateFolders,
    };
  };

  const baseCacheMemory = new Map<string, DatabaseState>();
  const getBaseCacheKey = (key: string) => `baqalaty_drive_base_state_${key}`;
  const readCachedBaseState = (storeKey: string): DatabaseState | null => {
    if (deps.loadCachedBaseState) return deps.loadCachedBaseState(storeKey);
    const mem = baseCacheMemory.get(storeKey);
    if (mem) return mem;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(getBaseCacheKey(storeKey));
        if (raw) {
          const parsed = JSON.parse(raw) as DatabaseState;
          baseCacheMemory.set(storeKey, parsed);
          return parsed;
        }
      }
    } catch {
      // Ignore storage cache errors
    }
    return null;
  };
  const writeCachedBaseState = (storeKey: string, state: DatabaseState) => {
    if (deps.saveCachedBaseState) {
      deps.saveCachedBaseState(storeKey, state);
      return;
    }
    const clone = JSON.parse(JSON.stringify(state)) as DatabaseState;
    baseCacheMemory.set(storeKey, clone);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(getBaseCacheKey(storeKey), JSON.stringify(clone));
      }
    } catch {
      // Non-fatal if localStorage is full; memory cache still works
    }
  };

  const reconcileWorkerSyncedOutbox = async (workerSyncedSeq: number) => {
    const prefs = deps.getPrefs();
    const localSeq = Number(prefs.google_drive_last_sync_seq || 0);
    if (!Number.isFinite(workerSyncedSeq) || workerSyncedSeq <= localSeq) return;
    const storeId = prefs.store_id || 1;
    const pending = filterStoreOutboxEvents(await deps.getPendingOutboxEvents().catch(() => []), storeId);
    const ids = pending.filter((e) => e.device_seq <= workerSyncedSeq).map((e) => e.event_id);
    if (ids.length > 0) {
      await deps.markOutboxSynced(ids).catch(() => undefined);
    }
    await deps.savePrefs({
      google_drive_last_sync_seq: workerSyncedSeq,
      google_drive_last_worker_synced_seq: workerSyncedSeq,
    });
  };

  const scheduleWorkerFallback = async (params: {
    storeFolderId: string;
    fileName: string;
    content?: string;
    base64?: string;
    encoding?: 'utf8' | 'gzip';
    contentType?: string;
    sha256: string;
    syncedSeq?: number;
    pendingCount: number;
    appProperties: Record<string, string>;
  }) => {
    if (!params.storeFolderId) return;
    await plugin
      .stageAndScheduleBackgroundSync({
        storeFolderId: params.storeFolderId,
        fileName: params.fileName,
        content: params.content,
        base64: params.base64,
        encoding: params.encoding,
        contentType: params.contentType,
        sha256: params.sha256,
        syncedSeq: params.syncedSeq,
        pendingCount: params.pendingCount,
        appProperties: params.appProperties,
      })
      .catch(() => undefined);
  };

  const runSafeRetentionPruning = async (storeFolderId: string, storeKey: string, newlyUploadedFileId: string) => {
    if (typeof plugin.deleteFile !== 'function' || syncing === false) return 0;
    try {
      const prefs = deps.getPrefs();
      const { dailyRetainCount, fullCheckpointRetainCount } = normalizeDriveRetentionConfig({
        dailyRetainCount: prefs.google_drive_retention_daily_count,
        fullCheckpointRetainCount: prefs.google_drive_retention_full_count,
      });
      const listRes = await plugin.listFiles({ storeFolderId });
      const metas = (listRes.files || [])
        .filter((f) => isSupportedDriveBackupFileName(f.name))
        .map((f) => mapDriveFileInfo(f, storeFolderId, storeKey))
        .map((f) => ({
          fileId: f.fileId,
          name: f.name,
          dateKey: f.dateKey,
          sizeBytes: f.sizeBytes,
          modifiedTime: f.modifiedTime,
          backupKind: f.backupKind || inferBackupKindFromName(f.name),
          baseSnapshotFileName: f.baseSnapshotFileName || null,
          baseSnapshotId: f.baseSnapshotId || null,
          isHealthy: true,
        }));
      const plan = computeSafeDriveRetentionPlan({
        files: metas,
        newlyUploadedFileId,
        dailyRetainCount,
        fullCheckpointRetainCount,
        isBusy: false,
      });
      let pruned = 0;
      for (const obsolete of plan.pruneFiles) {
        try {
          await plugin.deleteFile({ fileId: obsolete.fileId });
          pruned += 1;
        } catch {
          // Non-fatal; never fail a confirmed upload because pruning skipped an old file
        }
      }
      if (pruned > 0) {
        await deps.savePrefs({
          google_drive_last_pruned_count: pruned,
          google_drive_last_pruned_at: nowFn().toISOString(),
        });
      }
      return pruned;
    } catch {
      return 0;
    }
  };

  const performUpload = async (options?: {
    forceInitial?: boolean;
    forceFull?: boolean;
    dateKeyOverride?: string;
    scheduleOnlyIfOffline?: boolean;
  }): Promise<DriveUploadResult> => {
    if (!isAvailable()) {
      throw new DriveUserError('web_unavailable', WEB_UNAVAILABLE_MESSAGE);
    }
    const prefs = deps.getPrefs();
    if (!prefs.google_drive_connected || !prefs.google_drive_email) {
      throw new DriveUserError('not_connected', 'حساب Google Drive غير مرتبط حالياً. اربط حسابك أولاً.');
    }

    await deps.flushPendingWrites?.();

    const now = nowFn();
    const todayKey = options?.dateKeyOverride || getLocalDateKey(now);
    const storeId = prefs.store_id || 1;
    const userId = prefs.user_id || storeId;
    const deviceId = ensureLocalDeviceId(prefs, deps.savePrefs);
    const deviceTag = sanitizeDeviceTag(deviceId);
    const storeKey = prefs.google_drive_store_key || buildStoreDriveKey(prefs);
    const lastSyncedSeq = Number(prefs.google_drive_last_sync_seq || 0);
    const storePending = filterStoreOutboxEvents(await deps.getPendingOutboxEvents(), storeId);
    const isInitial = Boolean(options?.forceInitial || !prefs.google_drive_initial_snapshot_done);
    const currentSeq = Math.max(
      await deps.getCurrentDeviceSeq().catch(() => 0),
      storePending.length ? storePending[storePending.length - 1].device_seq : 0,
      lastSyncedSeq,
    );

    const currentState = deps.getState();
    const completeness = assessHistoricalCompleteness(currentState, prefs, storeId, {
      hasCloudAccountLinked: deps.hasCloudAccountLinked?.(),
    });
    const safeStorePrefs = extractSafeStorePreferences(prefs);
    const missedDays = enumerateMissingDateKeys(prefs.google_drive_last_sync_date, todayKey);
    const eventsToInclude = isInitial && deps.getAllOutboxEvents
      ? filterStoreOutboxEvents(await deps.getAllOutboxEvents(), storeId)
      : storePending.filter((evt) => evt.device_seq > lastSyncedSeq || evt.status !== 'sent');

    // Build full envelope (minified) and measure pretty JSON equivalent for honest savings metrics.
    const { json: fullMinifiedJson, sha256: fullDataSha256, envelope: fullEnvelope } = await buildDriveDailyEnvelope({
      state: currentState,
      storeId,
      userId,
      deviceId,
      storeKey,
      dateKey: todayKey,
      dayEvents: eventsToInclude,
      lastDeviceSeq: currentSeq,
      isInitialHistoricalSnapshot: isInitial,
      missedDaysCaughtUp: missedDays,
      storePreferences: safeStorePrefs,
      dataStartDate: completeness.dataStartDate,
      accountCreatedAt: completeness.accountCreatedAt,
      completenessStatus: completeness.completenessStatus,
      completenessWarnings: completeness.completenessWarnings,
      now,
    });
    const prettyEquivalentBytes = new TextEncoder().encode(JSON.stringify(fullEnvelope, null, 2)).byteLength;

    // P0 Mandatory Pre-Upload Validation Gate: NEVER upload a backup that restore would reject!
    const preUploadCheck = await verifyDriveEnvelopeIntegrity(fullEnvelope, storeId);
    if (!preUploadCheck.valid) {
      throw new DriveUserError(
        'integrity_failed',
        `تم إيقاف الرفع لحماية بياناتك لأن التحقق المسبق للنسخة رصد خللاً: ${preUploadCheck.errors[0] || 'بيانات غير مكتملة.'}`,
        preUploadCheck.errors.join(' | '),
      );
    }

    // Content-hash Deduplication: hash BOTH data AND safe store preferences + storeKey
    // so unchanged states are never re-uploaded, while preference/folder edits ALWAYS sync!
    const dedupFingerprint = await computeSha256Hex(
      canonicalizeForChecksum({
        dataSha256: fullDataSha256,
        storeKey,
        storePrefs: safeStorePrefs,
      }),
    );
    const prevUploadedHash = (prefs.google_drive_last_uploaded_sha256 || '').trim().toLowerCase();
    const canDedupSkip =
      !options?.forceInitial &&
      !options?.forceFull &&
      Boolean(prevUploadedHash) &&
      prevUploadedHash === dedupFingerprint.toLowerCase() &&
      Boolean(prefs.google_drive_initial_snapshot_done) &&
      prefs.google_drive_last_file_id;
    if (canDedupSkip) {
      const confirmedIds = storePending
        .filter((evt) => evt.device_seq <= currentSeq)
        .map((evt) => evt.event_id);
      if (confirmedIds.length > 0) {
        await deps.markOutboxSynced(confirmedIds);
      }
      const syncedAt = now.toISOString();
      const prevSaved = Number(prefs.google_drive_total_saved_bytes || 0);
      const prevSkips = Number(prefs.google_drive_dedup_skipped_count || 0);
      await deps.savePrefs({
        google_drive_last_sync_at: syncedAt,
        google_drive_last_sync_seq: currentSeq,
        google_drive_last_backup_mode: 'dedup_skipped',
        google_drive_dedup_skipped_count: prevSkips + 1,
        google_drive_total_saved_bytes: prevSaved + prettyEquivalentBytes,
        google_drive_last_error: '',
        google_drive_storage_quota_warning: false,
      });
      lastErrorKind = null;
      return {
        dateKey: todayKey,
        fileId: prefs.google_drive_last_file_id || '',
        fileName: prefs.google_drive_last_file_name || '',
        sizeBytes: 0,
        sha256: fullDataSha256,
        lastDeviceSeq: currentSeq,
        operationsUploaded: 0,
        syncedAt,
        isInitialHistoricalSnapshot: false,
        dataStartDate: completeness.dataStartDate,
        completenessStatus: completeness.completenessStatus,
        completenessWarnings: completeness.completenessWarnings,
        backupMode: 'dedup_skipped',
        compressed: true,
        prettyRawBytes: prettyEquivalentBytes,
        rawBytes: 0,
        savedBytes: prettyEquivalentBytes,
        compressionRatioPercent: 100,
        prunedCount: 0,
      };
    }

    // Compress full snapshot with GZIP and verify round-trip SHA-256
    const fullCompressed = await compressAndVerifyJsonBackup(fullMinifiedJson, prettyEquivalentBytes);

    // Evaluate Smart Incremental Delta vs Full Checkpoint
    let chosenBackupKind: 'full' | 'incremental' = 'full';
    let chosenPayload = fullCompressed;
    let chosenFileName = buildDriveBackupFileName({
      dateKey: todayKey,
      backupKind: 'full',
      deviceTag,
      compressed: fullCompressed.encoding === 'gzip',
    });
    let chosenInnerSha256 = fullDataSha256;
    let chosenChainIndex = 0;
    let baseMetaForProps: {
      baseSnapshotId?: string;
      baseSnapshotFileName?: string;
      baseSnapshotSha256?: string;
    } = {};

    const baseFileId = prefs.google_drive_base_snapshot_id || '';
    const baseFileName = prefs.google_drive_base_snapshot_file || '';
    const baseSha = prefs.google_drive_base_snapshot_sha256 || '';
    const currentChainLen = Number(prefs.google_drive_incremental_chain_len || 0);
    const cachedBaseState = !isInitial && !options?.forceFull && baseFileName && baseSha && currentChainLen < DEFAULT_INCREMENTAL_CHAIN_MAX_LEN
      ? readCachedBaseState(storeKey)
      : null;

    if (cachedBaseState && fullEnvelope.data) {
      try {
        const deltaResult = await buildIncrementalDeltaEnvelope({
          baseState: cachedBaseState,
          currentState: fullEnvelope.data,
          storeId,
          userId,
          deviceId,
          storeKey,
          dateKey: todayKey,
          baseSnapshotId: baseFileId || null,
          baseSnapshotFileName: baseFileName,
          baseSnapshotSha256: baseSha,
          previousBackupSha256: prevUploadedHash || baseSha,
          chainIndex: currentChainLen + 1,
          lastDeviceSeq: currentSeq,
          dayOperations: fullEnvelope.dayOperations,
          storePreferences: safeStorePrefs,
          dataStartDate: completeness.dataStartDate || undefined,
          completenessStatus: completeness.completenessStatus,
          completenessWarnings: completeness.completenessWarnings,
          now,
        });
        const deltaCompressed = await compressAndVerifyJsonBackup(deltaResult.json, prettyEquivalentBytes);
        // Only choose incremental if it is meaningfully smaller (< 80% of compressed full snapshot)
        if (deltaCompressed.stats.compressedBytes < fullCompressed.stats.compressedBytes * 0.8) {
          // Verify incremental reconstruction right now in memory BEFORE trusting/uploading it!
          const checkRebuild = await reconstructStateFromIncremental({
            baseState: cachedBaseState,
            baseSha256: baseSha,
            delta: deltaResult.envelope,
          });
          if (checkRebuild.ok) {
            chosenBackupKind = 'incremental';
            chosenPayload = deltaCompressed;
            chosenFileName = buildDriveBackupFileName({
              dateKey: todayKey,
              backupKind: 'incremental',
              deviceTag,
              compressed: deltaCompressed.encoding === 'gzip',
            });
            chosenInnerSha256 = deltaResult.sha256;
            chosenChainIndex = currentChainLen + 1;
            baseMetaForProps = {
              baseSnapshotId: baseFileId,
              baseSnapshotFileName: baseFileName,
              baseSnapshotSha256: baseSha,
            };
          }
        }
      } catch {
        // Safely fall back to full checkpoint on any delta error
      }
    }

    const appProperties: Record<string, string> = {
      app: 'baqalaty-pro',
      storeKey,
      storeId: String(storeId),
      dateKey: todayKey,
      sha256: chosenInnerSha256,
      lastDeviceSeq: String(currentSeq),
      operationsCount: String(fullEnvelope.operationsCount),
      formatVersion: String(DRIVE_DAILY_FORMAT_VERSION),
      backupKind: chosenBackupKind,
      encoding: chosenPayload.encoding,
      rawBytes: String(chosenPayload.stats.rawBytes),
      prettyRawBytes: String(prettyEquivalentBytes),
      savedBytes: String(chosenPayload.stats.savedVsPrettyBytes),
      chainIndex: String(chosenChainIndex),
      deviceTag,
      completenessStatus: completeness.completenessStatus,
      isInitial: isInitial ? '1' : '0',
      ...(completeness.dataStartDate ? { dataStartDate: completeness.dataStartDate } : {}),
      ...(baseMetaForProps.baseSnapshotId ? { baseSnapshotId: baseMetaForProps.baseSnapshotId } : {}),
      ...(baseMetaForProps.baseSnapshotFileName ? { baseSnapshotFileName: baseMetaForProps.baseSnapshotFileName } : {}),
      ...(baseMetaForProps.baseSnapshotSha256 ? { baseSnapshotSha256: baseMetaForProps.baseSnapshotSha256 } : {}),
    };

    if (!isOnline()) {
      if (options?.scheduleOnlyIfOffline && prefs.google_drive_store_folder_id) {
        await scheduleWorkerFallback({
          storeFolderId: prefs.google_drive_store_folder_id,
          fileName: chosenFileName,
          content: chosenPayload.encoding === 'utf8' ? chosenPayload.utf8 : undefined,
          base64: chosenPayload.encoding === 'gzip' ? chosenPayload.base64 : undefined,
          encoding: chosenPayload.encoding,
          contentType: chosenPayload.encoding === 'gzip' ? 'application/gzip' : 'application/json; charset=UTF-8',
          sha256: chosenInnerSha256,
          syncedSeq: currentSeq,
          pendingCount: storePending.length,
          appProperties,
        });
      }
      throw new DriveUserError(
        'offline',
        'لا يوجد اتصال بالإنترنت حالياً. تم حفظ جميع العمليات محلياً وسيتم رفعها تلقائياً عند عودة الشبكة.',
      );
    }

    let folders = await ensureConnectedFolders();

    const uploadWithFolderRecovery = async () => {
      const payloadArgs = {
        fileName: chosenFileName,
        content: chosenPayload.encoding === 'utf8' ? chosenPayload.utf8 : undefined,
        base64: chosenPayload.encoding === 'gzip' ? chosenPayload.base64 : undefined,
        encoding: chosenPayload.encoding,
        contentType: chosenPayload.encoding === 'gzip' ? 'application/gzip' : 'application/json; charset=UTF-8',
        sha256: chosenInnerSha256,
        appProperties,
      };
      try {
        return await plugin.uploadSnapshotAtomic({
          storeFolderId: folders.storeFolderId,
          ...payloadArgs,
        });
      } catch (err) {
        const mapped = toUserArabicDriveError(err, 'upload');
        if (mapped.kind === 'folder_missing') {
          folders = await ensureConnectedFolders({ forceRefresh: true });
          return await plugin.uploadSnapshotAtomic({
            storeFolderId: folders.storeFolderId,
            ...payloadArgs,
          });
        }
        throw mapped;
      }
    };

    try {
      const uploaded = await uploadWithFolderRecovery();

      if (!uploaded.verified || uploaded.verifiedSha256.toLowerCase() !== chosenInnerSha256.toLowerCase()) {
        throw new DriveUserError(
          'integrity_failed',
          'فشل التحقق من سلامة النسخة الاحتياطية أثناء الرفع. بياناتك المحلية محفوظة.',
        );
      }

      // ONLY mark outbox events as synced AFTER Drive confirms atomic upload + verification!
      const confirmedIds = storePending
        .filter((evt) => evt.device_seq <= currentSeq)
        .map((evt) => evt.event_id);
      if (confirmedIds.length > 0) {
        await deps.markOutboxSynced(confirmedIds);
      }

      // Update cached base state whenever we upload a full checkpoint
      if (chosenBackupKind === 'full') {
        writeCachedBaseState(storeKey, fullEnvelope.data);
      }

      const syncedAt = now.toISOString();
      const uploadedBytes = Number(uploaded.sizeBytes || chosenPayload.stats.compressedBytes);
      const prevUploadedTotal = Number(prefs.google_drive_total_uploaded_bytes || 0);
      const prevRawTotal = Number(prefs.google_drive_total_raw_bytes || 0);
      const prevSavedTotal = Number(prefs.google_drive_total_saved_bytes || 0);

      lastErrorKind = null;
      await deps.savePrefs({
        google_drive_last_sync_at: syncedAt,
        google_drive_last_upload_at: syncedAt,
        google_drive_last_sync_date: todayKey,
        google_drive_last_sync_seq: currentSeq,
        google_drive_last_file_id: uploaded.fileId,
        google_drive_last_file_name: uploaded.name || chosenFileName,
        google_drive_last_integrity_result: 'verified',
        google_drive_last_error: '',
        google_drive_initial_snapshot_done: true,
        google_drive_last_uploaded_sha256: dedupFingerprint,
        google_drive_last_backup_mode: chosenBackupKind,
        google_drive_incremental_chain_len: chosenBackupKind === 'full' ? 0 : chosenChainIndex,
        google_drive_total_uploaded_bytes: prevUploadedTotal + uploadedBytes,
        google_drive_total_raw_bytes: prevRawTotal + prettyEquivalentBytes,
        google_drive_total_saved_bytes: prevSavedTotal + chosenPayload.stats.savedVsPrettyBytes,
        google_drive_last_compression_ratio: chosenPayload.stats.savedVsPrettyPercent,
        google_drive_storage_quota_warning: false,
        ...(chosenBackupKind === 'full'
          ? {
              google_drive_base_snapshot_id: uploaded.fileId,
              google_drive_base_snapshot_file: uploaded.name || chosenFileName,
              google_drive_base_snapshot_sha256: fullDataSha256,
            }
          : {}),
      });

      // Safe retention pruning ONLY after new verified upload completes
      const prunedCount = await runSafeRetentionPruning(folders.storeFolderId, storeKey, uploaded.fileId);

      return {
        dateKey: todayKey,
        fileId: uploaded.fileId,
        fileName: uploaded.name || chosenFileName,
        sizeBytes: uploadedBytes,
        sha256: chosenInnerSha256,
        lastDeviceSeq: currentSeq,
        operationsUploaded: confirmedIds.length,
        syncedAt,
        isInitialHistoricalSnapshot: isInitial,
        dataStartDate: completeness.dataStartDate,
        completenessStatus: completeness.completenessStatus,
        completenessWarnings: completeness.completenessWarnings,
        backupMode: chosenBackupKind,
        compressed: chosenPayload.encoding === 'gzip',
        prettyRawBytes: prettyEquivalentBytes,
        rawBytes: chosenPayload.stats.rawBytes,
        savedBytes: chosenPayload.stats.savedVsPrettyBytes,
        compressionRatioPercent: chosenPayload.stats.savedVsPrettyPercent,
        prunedCount,
      };
    } catch (err) {
      const mapped = toUserArabicDriveError(err, 'upload');
      if (mapped.kind === 'quota_exceeded') {
        await deps.savePrefs({ google_drive_storage_quota_warning: true });
      }
      if (mapped.kind === 'offline' || mapped.kind === 'server_error' || mapped.kind === 'rate_limited') {
        await scheduleWorkerFallback({
          storeFolderId: folders.storeFolderId,
          fileName: chosenFileName,
          content: chosenPayload.encoding === 'utf8' ? chosenPayload.utf8 : undefined,
          base64: chosenPayload.encoding === 'gzip' ? chosenPayload.base64 : undefined,
          encoding: chosenPayload.encoding,
          contentType: chosenPayload.encoding === 'gzip' ? 'application/gzip' : 'application/json; charset=UTF-8',
          sha256: chosenInnerSha256,
          syncedSeq: currentSeq,
          pendingCount: storePending.length,
          appProperties,
        });
      }
      throw mapped;
    }
  };

  const uploadNow = async (options?: {
    forceInitial?: boolean;
    forceFull?: boolean;
    scheduleOnlyIfOffline?: boolean;
  }): Promise<DriveUploadResult> => {
    if (activeUpload) return activeUpload;
    syncing = true;
    await emitStatus();
    activeUpload = performUpload(options)
      .catch(async (err) => {
        throw await recordFailure(err, 'upload');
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
      throw new DriveUserError('web_unavailable', WEB_UNAVAILABLE_MESSAGE);
    }
    const prefs = deps.getPrefs();
    const { primary: storeKey, alternates } = getCandidateStoreKeys(prefs);
    let nativeStatus;
    try {
      nativeStatus = await plugin.connect({ storeKey, switchAccount });
    } catch (err) {
      throw await recordFailure(err, 'connect');
    }
    if (!nativeStatus.connected || !nativeStatus.email) {
      throw new DriveUserError('auth_expired', 'لم يكتمل ربط حساب Google Drive. يرجى المحاولة مجدداً.');
    }

    let folders;
    try {
      folders = await plugin.ensureFolders({
        rootName: GOOGLE_DRIVE_ROOT_FOLDER,
        backupsName: GOOGLE_DRIVE_BACKUPS_FOLDER,
        storeKey,
        alternateStoreKeys: alternates,
        forceRefresh: switchAccount,
      });
    } catch (err) {
      // Save connected account so user can retry without disconnecting!
      await deps.savePrefs({
        google_drive_connected: true,
        google_drive_email: nativeStatus.email,
        google_drive_store_key: storeKey,
        google_drive_initial_snapshot_done: false,
      });
      const mapped = await recordFailure(err, 'connect');
      const status = await emitStatus();
      return { status, initialUploadError: mapped.message };
    }

    lastDuplicateFolderCount = Number(folders.duplicateFolderCount || 0);
    lastKnownAlternateFolders = Array.isArray(folders.alternateStoreFolders)
      ? folders.alternateStoreFolders
      : [];

    await deps.savePrefs({
      google_drive_connected: true,
      google_drive_email: nativeStatus.email,
      google_drive_store_key: folders.resolvedStoreKey || storeKey,
      google_drive_root_folder_id: folders.rootFolderId,
      google_drive_backups_folder_id: folders.backupsFolderId,
      google_drive_store_folder_id: folders.storeFolderId,
      google_drive_auto_sync: true,
      google_drive_last_error: '',
      // First link / switch account MUST NOT be marked complete until initial full snapshot uploads & verifies!
      google_drive_initial_snapshot_done: false,
    });

    let initialUpload: DriveUploadResult | undefined;
    let initialUploadError: string | undefined;
    try {
      initialUpload = await uploadNow({ forceInitial: true, scheduleOnlyIfOffline: true });
    } catch (err) {
      const mapped = await recordFailure(err, 'upload');
      initialUploadError = mapped.message;
      await deps.savePrefs({ google_drive_initial_snapshot_done: false });
    }

    const status = await emitStatus();
    return { status, initialUpload, initialUploadError };
  };

  const disconnect = async (): Promise<DriveSyncStateSnapshot> => {
    if (isAvailable()) {
      await plugin.disconnect().catch(() => undefined);
    }
    lastErrorKind = null;
    lastDuplicateFolderCount = 0;
    lastKnownAlternateFolders = [];
    await deps.savePrefs({
      google_drive_connected: false,
      google_drive_email: '',
      google_drive_root_folder_id: '',
      google_drive_backups_folder_id: '',
      google_drive_store_folder_id: '',
      google_drive_last_error: '',
      google_drive_last_uploaded_sha256: '',
      google_drive_base_snapshot_id: '',
      google_drive_base_snapshot_file: '',
      google_drive_base_snapshot_sha256: '',
      google_drive_incremental_chain_len: 0,
      google_drive_storage_quota_warning: false,
    });
    return emitStatus();
  };

  const listFilesFromFolder = async (folderId: string, fallbackStoreKey: string): Promise<DriveBackupFileSummary[]> => {
    const res = await plugin.listFiles({ storeFolderId: folderId });
    return (res.files || [])
      .filter((f) => isSupportedDriveBackupFileName(f.name))
      .map((f) => mapDriveFileInfo(f, folderId, fallbackStoreKey));
  };

  const listDailyFiles = async (): Promise<DriveBackupFileSummary[]> => {
    if (!isAvailable()) {
      throw new DriveUserError('web_unavailable', WEB_UNAVAILABLE_MESSAGE);
    }
    const prefs = deps.getPrefs();
    if (!prefs.google_drive_connected || !prefs.google_drive_email) {
      throw new DriveUserError('not_connected', 'حساب Google Drive غير مرتبط حالياً. اربط حسابك أولاً.');
    }
    if (!isOnline()) {
      throw new DriveUserError('offline', 'تعذر الاتصال بحساب Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.');
    }

    try {
      let folders = await ensureConnectedFolders();
      let primaryFiles: DriveBackupFileSummary[];
      try {
        primaryFiles = await listFilesFromFolder(folders.storeFolderId, folders.storeKey);
      } catch (err) {
        const mapped = toUserArabicDriveError(err, 'list');
        if (mapped.kind === 'folder_missing') {
          folders = await ensureConnectedFolders({ forceRefresh: true });
          primaryFiles = await listFilesFromFolder(folders.storeFolderId, folders.storeKey);
        } else {
          throw mapped;
        }
      }

      const mergedById = new Map<string, DriveBackupFileSummary>();
      for (const f of primaryFiles) mergedById.set(f.fileId, f);

      // Check alternate / duplicate store folders (e.g. store_local_1 vs store_<cloud_id>) without creating empties.
      for (const alt of folders.alternateStoreFolders) {
        if (!alt.folderId || alt.folderId === folders.storeFolderId) continue;
        try {
          const altFiles = await listFilesFromFolder(alt.folderId, alt.storeKey);
          for (const f of altFiles) {
            if (!mergedById.has(f.fileId)) {
              mergedById.set(f.fileId, f);
            }
          }
        } catch (altErr) {
          const mappedAlt = toUserArabicDriveError(altErr, 'list');
          if (mappedAlt.kind === 'auth_expired' || mappedAlt.kind === 'permission_denied') {
            throw mappedAlt;
          }
        }
      }

      const sorted = Array.from(mergedById.values()).sort((a, b) => {
        const dateCmp = b.dateKey.localeCompare(a.dateKey);
        if (dateCmp !== 0) return dateCmp;
        return (b.modifiedTime || '').localeCompare(a.modifiedTime || '');
      });

      lastErrorKind = null;
      await deps.savePrefs({
        google_drive_last_file_count: sorted.length,
        google_drive_last_error: '',
      });
      await emitStatus();
      return sorted;
    } catch (err) {
      throw await recordFailure(err, 'list');
    }
  };

  /**
   * Loads ALL available backup files sorted newest -> oldest with real integrity inspection.
   * Does NOT auto-restore any file — the user explicitly inspects and picks which backup to restore.
   */
  const listRestoreCatalog = async (): Promise<DriveRestoreCatalogItem[]> => {
    const files = await listDailyFiles();
    if (files.length === 0) {
      throw new DriveUserError('no_backups', 'لم يتم العثور على نسخ احتياطية لهذا المتجر.');
    }
    const prefs = deps.getPrefs();
    const expectedStoreId = prefs.store_id || 1;
    const useDeepVerify = files.length <= 25;
    const catalog: DriveRestoreCatalogItem[] = [];

    for (const file of files) {
      if (!useDeepVerify && file.storeId !== undefined) {
        const storeMismatch = file.storeId !== expectedStoreId;
        const kindLabel = file.backupKind === 'incremental' ? 'متدرجة' : file.backupKind === 'full' ? 'كاملة' : 'قياسية';
        catalog.push({
          file,
          status: storeMismatch ? 'store_mismatch' : 'valid',
          statusLabelAr: storeMismatch
            ? 'متجر مختلف'
            : file.completenessStatus === 'partial'
              ? `سليمة (${kindLabel} جزئية)`
              : `سليمة (${kindLabel})`,
          errorAr: storeMismatch ? 'هذه النسخة لا تخص متجرك.' : null,
          updatedAt: file.modifiedTime || null,
          dataStartDate: file.dataStartDate ?? null,
          storeId: file.storeId ?? null,
          storeKey: file.storeKey ?? null,
          lastDeviceSeq: file.lastDeviceSeq ?? 0,
          operationsCount: file.operationsCount ?? 0,
          completenessStatus: file.completenessStatus ?? 'complete',
          completenessWarnings: [],
          hasStorePreferences: true,
          isInitialHistoricalSnapshot: Boolean(file.isInitialHistoricalSnapshot),
          candidate: null,
        });
        continue;
      }

      try {
        const downloaded = await plugin.downloadFile({ fileId: file.fileId });
        const decoded = await decodeBackupPayloadToJson({ content: downloaded.content, fileName: file.name });
        let parsed = JSON.parse(decoded.json) as Record<string, unknown>;
        if (isIncrementalBackupEnvelope(parsed)) {
          parsed = await resolveAndReconstructIfIncremental(parsed, expectedStoreId);
        }
        const report = await verifyDriveEnvelopeIntegrity(parsed, expectedStoreId);
        const resolvedStoreId = report.metadata.store_id ?? file.storeId ?? null;
        const resolvedStoreKey = report.storeKey ?? file.storeKey ?? null;
        if (report.isStoreMismatch) {
          catalog.push({
            file: { ...file, storeId: resolvedStoreId ?? undefined, storeKey: resolvedStoreKey ?? undefined },
            status: 'store_mismatch',
            statusLabelAr: 'متجر مختلف',
            errorAr: 'هذه النسخة لا تخص متجرك.',
            updatedAt: report.updatedAt,
            dataStartDate: report.dataStartDate,
            storeId: resolvedStoreId,
            storeKey: resolvedStoreKey,
            lastDeviceSeq: report.lastDeviceSeq,
            operationsCount: report.operationsCount,
            completenessStatus: report.completenessStatus,
            completenessWarnings: report.completenessWarnings,
            hasStorePreferences: Boolean(report.storePreferences),
            isInitialHistoricalSnapshot: report.isInitialHistoricalSnapshot,
            candidate: null,
          });
          continue;
        }
        if (!report.valid || !report.state || !report.counts) {
          catalog.push({
            file,
            status: 'corrupt',
            statusLabelAr: 'تالفة',
            errorAr: report.errors[0] || 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.',
            updatedAt: report.updatedAt,
            dataStartDate: report.dataStartDate,
            storeId: resolvedStoreId,
            storeKey: resolvedStoreKey,
            lastDeviceSeq: report.lastDeviceSeq,
            operationsCount: report.operationsCount,
            completenessStatus: report.completenessStatus,
            completenessWarnings: report.completenessWarnings,
            hasStorePreferences: Boolean(report.storePreferences),
            isInitialHistoricalSnapshot: report.isInitialHistoricalSnapshot,
            candidate: null,
          });
          continue;
        }
        const enrichedFile: DriveBackupFileSummary = {
          ...file,
          storeId: resolvedStoreId ?? undefined,
          storeKey: resolvedStoreKey ?? undefined,
          dataStartDate: report.dataStartDate ?? file.dataStartDate,
          completenessStatus: report.completenessStatus,
          isInitialHistoricalSnapshot: report.isInitialHistoricalSnapshot,
        };
        catalog.push({
          file: enrichedFile,
          status: 'valid',
          statusLabelAr: report.completenessStatus === 'partial' ? 'سليمة (جزئية)' : 'سليمة',
          errorAr: null,
          updatedAt: report.updatedAt,
          dataStartDate: report.dataStartDate,
          storeId: resolvedStoreId,
          storeKey: resolvedStoreKey,
          lastDeviceSeq: report.lastDeviceSeq,
          operationsCount: report.operationsCount,
          completenessStatus: report.completenessStatus,
          completenessWarnings: report.completenessWarnings,
          hasStorePreferences: Boolean(report.storePreferences),
          isInitialHistoricalSnapshot: report.isInitialHistoricalSnapshot,
          candidate: {
            file: enrichedFile,
            report,
            lastDeviceSeq: report.lastDeviceSeq,
            operationsCount: report.operationsCount,
            updatedAt: report.updatedAt,
            dataStartDate: report.dataStartDate,
            completenessStatus: report.completenessStatus,
            completenessWarnings: report.completenessWarnings,
            hasStorePreferences: Boolean(report.storePreferences),
            isFallback: false,
            skippedCorruptFiles: [],
          },
        });
      } catch (err) {
        const mapped = toUserArabicDriveError(err, 'restore');
        if (mapped.kind === 'auth_expired' || mapped.kind === 'permission_denied' || mapped.kind === 'offline') {
          throw await recordFailure(mapped, 'restore');
        }
        catalog.push({
          file,
          status: 'corrupt',
          statusLabelAr: 'تالفة',
          errorAr: mapped.message,
          updatedAt: file.modifiedTime || null,
          dataStartDate: file.dataStartDate ?? null,
          storeId: file.storeId ?? null,
          storeKey: file.storeKey ?? null,
          lastDeviceSeq: file.lastDeviceSeq ?? 0,
          operationsCount: file.operationsCount ?? 0,
          completenessStatus: file.completenessStatus ?? 'complete',
          completenessWarnings: [],
          hasStorePreferences: false,
          isInitialHistoricalSnapshot: Boolean(file.isInitialHistoricalSnapshot),
          candidate: null,
        });
      }
    }
    return catalog;
  };

  /**
   * Finds the newest valid, uncorrupted backup belonging to this store (preserved for automated callers/tests).
   * The interactive UI uses listRestoreCatalog() so the user selects the file manually.
   */
  const findLatestValidBackup = async (): Promise<DriveRestoreCandidate> => {
    const files = await listDailyFiles();
    if (files.length === 0) {
      throw new DriveUserError('no_backups', 'لم يتم العثور على نسخ احتياطية لهذا المتجر.');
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
            dataStartDate: report.dataStartDate,
            completenessStatus: report.completenessStatus,
            completenessWarnings: report.completenessWarnings,
            hasStorePreferences: Boolean(report.storePreferences),
            isFallback: i > 0,
            skippedCorruptFiles,
          };
        }
        skippedCorruptFiles.push(file.name);
      } catch (err) {
        const mapped = toUserArabicDriveError(err, 'restore');
        if (mapped.kind === 'auth_expired' || mapped.kind === 'permission_denied' || mapped.kind === 'offline') {
          throw mapped;
        }
        skippedCorruptFiles.push(file.name);
      }
    }

    throw new DriveUserError(
      'integrity_failed',
      'النسخة الاحتياطية تالفة ولا يمكن استعادتها. لم يتم تعديل بيانات المتجر.',
    );
  };

  const restoreFromCandidate = async (candidate: DriveRestoreCandidate) => {
    if (!isOnline()) {
      throw new DriveUserError('offline', 'تعذر الاتصال بحساب Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.');
    }
    const prefs = deps.getPrefs();
    const expectedStoreId = prefs.store_id || 1;
    let parsed: Record<string, unknown>;
    try {
      const downloaded = await plugin.downloadFile({ fileId: candidate.file.fileId });
      const decoded = await decodeBackupPayloadToJson({ content: downloaded.content, fileName: candidate.file.name });
      parsed = JSON.parse(decoded.json) as Record<string, unknown>;
      if (isIncrementalBackupEnvelope(parsed)) {
        parsed = await resolveAndReconstructIfIncremental(parsed, expectedStoreId);
      }
    } catch (err) {
      throw await recordFailure(err, 'restore');
    }

    const preCheck = await verifyDriveEnvelopeIntegrity(parsed, expectedStoreId);
    if (preCheck.isStoreMismatch) {
      throw await recordFailure(new DriveUserError('store_mismatch', 'هذه النسخة لا تخص متجرك.'), 'restore');
    }
    if (!preCheck.valid) {
      throw await recordFailure(
        new DriveUserError('integrity_failed', 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.'),
        'restore',
      );
    }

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

    const safeIncomingPrefs = extractOnlySafeIncomingPreferences(preCheck.storePreferences);
    const restoredAt = nowFn().toISOString();
    lastErrorKind = null;
    await deps.savePrefs({
      ...safeIncomingPrefs,
      google_drive_last_sync_at: restoredAt,
      google_drive_last_restore_at: restoredAt,
      google_drive_last_sync_date: candidate.file.dateKey,
      google_drive_last_file_id: candidate.file.fileId,
      google_drive_last_file_name: candidate.file.name,
      google_drive_last_integrity_result: 'verified',
      google_drive_last_error: '',
    });
    await plugin
      .recordDiagnostic?.({
        lastFileId: candidate.file.fileId,
        lastFileName: candidate.file.name,
        lastRestoreAt: restoredAt,
        lastIntegrityResult: 'verified',
      })
      .catch(() => undefined);

    await emitStatus();
    return {
      restoredDate: candidate.file.dateKey,
      safetyFile: gate.safetyFile,
      counts: gate.counts,
      balances: gate.balances,
      isFallback: candidate.isFallback,
      skippedCorruptFiles: candidate.skippedCorruptFiles,
      restoredPreferencesCount: Object.keys(safeIncomingPrefs).length,
      dataStartDate: preCheck.dataStartDate,
      completenessStatus: preCheck.completenessStatus,
      completenessWarnings: preCheck.completenessWarnings,
    };
  };

  const mergeRemoteFileSafely = async (fileId: string): Promise<DriveMergeResult> => {
    const prefs = deps.getPrefs();
    const storeId = prefs.store_id || 1;
    const localDeviceId = ensureLocalDeviceId(prefs, deps.savePrefs);
    const downloaded = await plugin.downloadFile({ fileId });
    const parsed = JSON.parse(downloaded.content);
    const report = await verifyDriveEnvelopeIntegrity(parsed, storeId);
    if (report.isStoreMismatch) {
      throw new DriveUserError('store_mismatch', 'هذه النسخة لا تخص متجرك.');
    }
    if (!report.valid || !report.state) {
      throw new DriveUserError('integrity_failed', 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.');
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
      throw new DriveUserError(
        'integrity_failed',
        'تم إيقاف الدمج التلقائي لحماية الأرصدة والحسابات. بقيت بياناتك الحالية آمنة.',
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
      const patch: Partial<SharedPreferences> = {};
      if (native.lastBackgroundSyncAt) patch.google_drive_last_sync_at = native.lastBackgroundSyncAt;
      if (native.lastUploadAt) patch.google_drive_last_upload_at = native.lastUploadAt;
      if (native.lastRestoreAt) patch.google_drive_last_restore_at = native.lastRestoreAt;
      if (native.lastFileId) patch.google_drive_last_file_id = native.lastFileId;
      if (native.lastFileName) patch.google_drive_last_file_name = native.lastFileName;
      if (typeof native.lastFileCount === 'number' && native.lastFileCount >= 0) {
        patch.google_drive_last_file_count = native.lastFileCount;
      }
      if (native.lastIntegrityResult) patch.google_drive_last_integrity_result = native.lastIntegrityResult;
      if (Object.keys(patch).length > 0) {
        await deps.savePrefs(patch);
      }
      const cleanNativeError = native.lastBackgroundError
        ? toUserArabicDriveError(native.lastBackgroundError, 'general').message
        : null;
      if (native.lastWorkerSyncedSeq && native.lastWorkerSyncedSeq > Number(deps.getPrefs().google_drive_last_sync_seq || 0)) {
        await reconcileWorkerSyncedOutbox(native.lastWorkerSyncedSeq);
      }
      return emitStatus({
        available: native.available,
        connected: native.connected,
        email: native.email,
        storeKey: native.storeKey,
        lastFolderId: native.lastFolderId || native.storeFolderId || deps.getPrefs().google_drive_store_folder_id || null,
        needsInteractiveAuth: native.needsInteractiveAuth,
        lastError: cleanNativeError || deps.getPrefs().google_drive_last_error || null,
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
    if (typeof plugin.getStatus === 'function') {
      const native = await plugin.getStatus().catch(() => null);
      if (native?.lastWorkerSyncedSeq && native.lastWorkerSyncedSeq > Number(prefs.google_drive_last_sync_seq || 0)) {
        await reconcileWorkerSyncedOutbox(native.lastWorkerSyncedSeq);
      }
    }
    const todayKey = getLocalDateKey(nowFn());
    const pending = filterStoreOutboxEvents(await deps.getPendingOutboxEvents().catch(() => []), prefs.store_id || 1);
    const needsRollover = Boolean(prefs.google_drive_last_sync_date && prefs.google_drive_last_sync_date < todayKey);
    const needsInitial = !prefs.google_drive_initial_snapshot_done;
    if (pending.length > 0 || needsRollover || needsInitial) {
      await uploadNow({ forceInitial: needsInitial, scheduleOnlyIfOffline: true }).catch(() => undefined);
    }
  };

  const inspectBackupFile = async (file: DriveBackupFileSummary): Promise<DriveRestoreCandidate> => {
    if (!isOnline()) {
      throw new DriveUserError('offline', 'تعذر الاتصال بحساب Google Drive. تحقق من اتصال الإنترنت وحاول مجدداً.');
    }
    const prefs = deps.getPrefs();
    const expectedStoreId = prefs.store_id || 1;
    let parsed: Record<string, unknown>;
    try {
      const downloaded = await plugin.downloadFile({ fileId: file.fileId });
      const decoded = await decodeBackupPayloadToJson({ content: downloaded.content, fileName: file.name });
      parsed = JSON.parse(decoded.json) as Record<string, unknown>;
      if (isIncrementalBackupEnvelope(parsed)) {
        parsed = await resolveAndReconstructIfIncremental(parsed, expectedStoreId);
      }
    } catch (err) {
      throw await recordFailure(err, 'restore');
    }
    const report = await verifyDriveEnvelopeIntegrity(parsed, expectedStoreId);
    if (report.isStoreMismatch) {
      throw new DriveUserError('store_mismatch', 'هذه النسخة لا تخص متجرك.');
    }
    if (!report.valid || !report.state || !report.counts) {
      throw new DriveUserError('integrity_failed', `تعذر التحقق من النسخة: ${report.errors[0] || 'بيانات غير صالحة.'}`);
    }
    return {
      file: {
        ...file,
        storeId: report.metadata.store_id ?? file.storeId,
        storeKey: report.storeKey ?? file.storeKey,
        dataStartDate: report.dataStartDate ?? file.dataStartDate,
        completenessStatus: report.completenessStatus,
        isInitialHistoricalSnapshot: report.isInitialHistoricalSnapshot,
      },
      report,
      lastDeviceSeq: report.lastDeviceSeq,
      operationsCount: report.operationsCount,
      updatedAt: report.updatedAt,
      dataStartDate: report.dataStartDate,
      completenessStatus: report.completenessStatus,
      completenessWarnings: report.completenessWarnings,
      hasStorePreferences: Boolean(report.storePreferences),
      isFallback: false,
      skippedCorruptFiles: [],
    };
  };

  /**
   * Restores a backup JSON file chosen directly by the user from Google Drive (or file picker).
   * Supports full Drive v2 envelopes, IntegrityBackupEnvelope, and DailySyncFileDocument.
   * Restores all database records and safe store preferences atomically as if the app was never deleted.
   */
  const resolveAndReconstructIfIncremental = async (
    rawParsed: Record<string, unknown>,
    expectedStoreId: number,
  ): Promise<Record<string, unknown>> => {
    if (!isIncrementalBackupEnvelope(rawParsed)) {
      return rawParsed;
    }
    const delta = rawParsed as unknown as DriveIncrementalBackupEnvelope;
    let baseState: DatabaseState | null = null;
    let baseSha = '';

    // 1) Try local base cache if hash matches (fast offline/online path)
    const cached = readCachedBaseState(delta.storeKey);
    if (cached) {
      const cachedSha = await computeSha256Hex(canonicalizeForChecksum(cached));
      if (cachedSha.toLowerCase() === delta.baseSnapshotSha256.toLowerCase()) {
        baseState = cached;
        baseSha = cachedSha;
      }
    }

    // 2) Otherwise automatically locate & download base full snapshot from Google Drive!
    if (!baseState) {
      if (!isOnline() || !isAvailable() || !deps.getPrefs().google_drive_connected) {
        throw await recordFailure(
          new DriveUserError(
            'integrity_failed',
            `هذه نسخة متدرجة وتحتاج النسخة الأساسية "${delta.baseSnapshotFileName}" لإعادة البناء. اربط حساب Google Drive بالإنترنت ليتم إحضارها تلقائياً.`,
          ),
          'restore',
        );
      }
      const files = await listDailyFiles();
      const baseFile = files.find(
        (f) =>
          (delta.baseSnapshotId && f.fileId === delta.baseSnapshotId) ||
          f.name.toLowerCase() === delta.baseSnapshotFileName.toLowerCase(),
      );
      if (!baseFile) {
        throw await recordFailure(
          new DriveUserError(
            'file_missing',
            `النسخة الأساسية المطلوبة "${delta.baseSnapshotFileName}" غير موجودة في Google Drive. لم يتم استبدال أي بيانات محلية.`,
          ),
          'restore',
        );
      }
      const downloadedBase = await plugin.downloadFile({ fileId: baseFile.fileId });
      const decodedBase = await decodeBackupPayloadToJson({ content: downloadedBase.content, fileName: baseFile.name });
      const baseEnvelope = JSON.parse(decodedBase.json) as Record<string, unknown>;
      const baseVerify = await verifyDriveEnvelopeIntegrity(baseEnvelope, expectedStoreId);
      if (!baseVerify.valid || !baseVerify.state) {
        throw await recordFailure(
          new DriveUserError(
            'integrity_failed',
            `تعذر التحقق من سلامة النسخة الأساسية "${delta.baseSnapshotFileName}": ${baseVerify.errors[0] || 'بيانات غير صالحة.'}`,
          ),
          'restore',
        );
      }
      baseState = baseVerify.state;
      baseSha = await computeSha256Hex(canonicalizeForChecksum(baseState));
    }

    const rebuilt = await reconstructStateFromIncremental({
      baseState,
      baseSha256: baseSha,
      delta,
    });
    if (!rebuilt.ok) {
      throw await recordFailure(new DriveUserError('integrity_failed', rebuilt.errorAr, rebuilt.reasonCode), 'restore');
    }

    // Wrap reconstructed state into a clean verified DriveDailyBackupEnvelope for executeSafeRestore
    const full = await buildDriveDailyEnvelope({
      state: rebuilt.state,
      storeId: delta.store_id,
      userId: delta.user_id,
      deviceId: delta.device_id,
      storeKey: delta.storeKey,
      dateKey: delta.dateKey,
      dayEvents: delta.dayOperations.map((op) => ({
        ...op,
        payload_json: '{}',
        status: 'sent' as const,
        attempts: 0,
        last_error: null,
        operation: (op.operation === 'delete' ? 'delete' : op.operation === 'create' ? 'create' : 'update') as 'create' | 'update' | 'delete',
      })),
      lastDeviceSeq: delta.lastDeviceSeq,
      isInitialHistoricalSnapshot: false,
      storePreferences: delta.storePreferences,
      dataStartDate: delta.dataStartDate,
      completenessStatus: delta.completenessStatus,
      completenessWarnings: delta.completenessWarnings,
      now: new Date(delta.updatedAt || nowFn().toISOString()),
    });
    return full.envelope as unknown as Record<string, unknown>;
  };

  const restoreFromPickedFile = async (picked: {
    fileName: string;
    content: string;
    base64?: string;
    sizeBytes?: number;
  }) => {
    let parsed: Record<string, unknown>;
    try {
      const decoded = await decodeBackupPayloadToJson({
        content: picked.content,
        base64: picked.base64,
        fileName: picked.fileName,
      });
      const raw = JSON.parse(decoded.json);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('not_object');
      }
      parsed = raw as Record<string, unknown>;
    } catch {
      throw await recordFailure(
        new DriveUserError('integrity_failed', 'الملف المختار تالف أو ليس نسخة احتياطية صالحة من بقالتي برو.'),
        'restore',
      );
    }

    const prefs = deps.getPrefs();
    const currentStoreId = prefs.store_id || 1;
    const currentState = deps.getState();
    const isCurrentStoreEmpty =
      (currentState.products || []).filter((r) => r.store_id === currentStoreId).length === 0 &&
      (currentState.customers || []).filter((r) => r.store_id === currentStoreId).length === 0 &&
      (currentState.sales || []).filter((r) => r.store_id === currentStoreId).length === 0 &&
      (currentState.returns || []).filter((r) => r.store_id === currentStoreId).length === 0 &&
      (currentState.expenses || []).filter((r) => r.store_id === currentStoreId).length === 0 &&
      (currentState.customer_payments || []).filter((r) => r.store_id === currentStoreId).length === 0;

    const rawBackupStoreId = Number(parsed.store_id ?? parsed.storeId ?? NaN);
    const backupStoreId = Number.isInteger(rawBackupStoreId) && rawBackupStoreId > 0 ? rawBackupStoreId : null;

    if (!isCurrentStoreEmpty && backupStoreId !== null && backupStoreId !== currentStoreId) {
      throw await recordFailure(new DriveUserError('store_mismatch', 'هذه النسخة لا تخص متجرك.'), 'restore');
    }

    // On a fresh/reinstalled empty device, validate strictly against the backup's own store_id
    // so mixed-store tampering is still blocked while allowing seamless device migration.
    const expectedStoreId = isCurrentStoreEmpty && backupStoreId !== null ? backupStoreId : currentStoreId;
    if (isIncrementalBackupEnvelope(parsed)) {
      parsed = await resolveAndReconstructIfIncremental(parsed, expectedStoreId);
    }
    const isDriveV2Envelope = typeof parsed.envelopeSha256 === 'string' && parsed.envelopeSha256.trim().length > 0;

    let report: BackupIntegrityReport;
    let storePreferences: Partial<SharedPreferences> | null = null;
    let dataStartDate: string | null = null;
    let completenessStatus: 'complete' | 'partial' = 'complete';
    let completenessWarnings: string[] = [];
    let resolvedStoreKey: string | null = null;

    if (isDriveV2Envelope) {
      const driveReport = await verifyDriveEnvelopeIntegrity(parsed, expectedStoreId, { allowDuplicateQuickProducts: true });
      if (driveReport.isStoreMismatch) {
        throw await recordFailure(new DriveUserError('store_mismatch', 'هذه النسخة لا تخص متجرك.'), 'restore');
      }
      if (!driveReport.valid || !driveReport.state || !driveReport.counts) {
        const detail = driveReport.errors[0] || 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.';
        throw await recordFailure(
          new DriveUserError('integrity_failed', `تعذر استعادة النسخة: ${detail}`, driveReport.errors.join(' | ')),
          'restore',
        );
      }
      report = driveReport;
      storePreferences = driveReport.storePreferences;
      dataStartDate = driveReport.dataStartDate;
      completenessStatus = driveReport.completenessStatus;
      completenessWarnings = driveReport.completenessWarnings;
      resolvedStoreKey = driveReport.storeKey;
    } else {
      const genericReport = await verifyBackupIntegrity(parsed, {
        expectedStoreId,
        requireMetadata: false,
        requireSha256: false,
        allowLegacyWithoutSchemaVersion: true,
        allowOrphanHistoricalRefs: true,
        allowDuplicateQuickProducts: true,
      });
      const isStoreMismatch = genericReport.errors.some(
        (e) => e.includes('متجراً آخر') || e.includes('متجراً مختلفاً') || e.includes('لا يطابق المتجر الحالي'),
      );
      if (isStoreMismatch) {
        throw await recordFailure(new DriveUserError('store_mismatch', 'هذه النسخة لا تخص متجرك.'), 'restore');
      }
      if (!genericReport.valid || !genericReport.state || !genericReport.counts) {
        const detail = genericReport.errors[0] || 'النسخة الاحتياطية تالفة ولا يمكن استعادتها.';
        throw await recordFailure(
          new DriveUserError('integrity_failed', `تعذر استعادة النسخة: ${detail}`, genericReport.errors.join(' | ')),
          'restore',
        );
      }
      report = genericReport;
      storePreferences =
        parsed.storePreferences && typeof parsed.storePreferences === 'object' && !Array.isArray(parsed.storePreferences)
          ? (parsed.storePreferences as Partial<SharedPreferences>)
          : null;
      dataStartDate = typeof parsed.dataStartDate === 'string' && parsed.dataStartDate.trim() ? parsed.dataStartDate.trim() : null;
      resolvedStoreKey = typeof parsed.storeKey === 'string' && parsed.storeKey.trim() ? parsed.storeKey.trim() : null;
    }

    const gate = await executeSafeRestore({
      rawPayload: parsed,
      expectedStoreId,
      verifyOptions: isDriveV2Envelope
        ? { requireMetadata: true, requireSha256: true, allowLegacyWithoutSchemaVersion: false, allowOrphanHistoricalRefs: true, allowDuplicateQuickProducts: true }
        : { requireMetadata: false, requireSha256: false, allowLegacyWithoutSchemaVersion: true, allowOrphanHistoricalRefs: true, allowDuplicateQuickProducts: true },
      getCurrentState: () => deps.getState(),
      mergeState: (currentSnapshot, remoteState) => mergeSanitizedRestoreState(currentSnapshot, remoteState),
      saveSafetySnapshot: (snapshot) => deps.saveLocalSafetySnapshot(snapshot),
      applyAtomicRestore: (nextState) => deps.applyAtomicRestore(nextState),
      rollbackAtomicRestore: (prevState) => deps.applyAtomicRestore(prevState),
      setWritesPaused: (paused) => deps.setWritesPaused(paused),
      setSyncPaused: (paused) => deps.setSyncPaused(paused),
    });

    const safeIncomingPrefs = extractOnlySafeIncomingPreferences(storePreferences);
    const restoredAt = nowFn().toISOString();
    const dateKeyMatch = picked.fileName.match(/(\d{4}-\d{2}-\d{2})/);
    const restoredDate =
      (typeof parsed.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.dateKey) ? parsed.dateKey : null) ||
      (dateKeyMatch ? dateKeyMatch[1] : getLocalDateKey(nowFn()));

    const prefsPatch: Partial<SharedPreferences> = {
      ...safeIncomingPrefs,
      google_drive_last_sync_at: restoredAt,
      google_drive_last_restore_at: restoredAt,
      google_drive_last_sync_date: restoredDate,
      google_drive_last_file_name: picked.fileName,
      google_drive_last_integrity_result: 'verified',
      google_drive_last_error: '',
      ...(resolvedStoreKey ? { google_drive_store_key: resolvedStoreKey } : {}),
    };
    if (isCurrentStoreEmpty && report.metadata.store_id) {
      prefsPatch.store_id = report.metadata.store_id;
    }
    if (isCurrentStoreEmpty && report.metadata.user_id) {
      prefsPatch.user_id = report.metadata.user_id;
    }

    lastErrorKind = null;
    await deps.savePrefs(prefsPatch);
    await plugin
      .recordDiagnostic?.({
        lastFileName: picked.fileName,
        lastRestoreAt: restoredAt,
        lastIntegrityResult: 'verified',
      })
      .catch(() => undefined);

    if (report.state && resolvedStoreKey) {
      writeCachedBaseState(resolvedStoreKey, report.state);
    }
    await emitStatus();
    return {
      fileName: picked.fileName,
      restoredDate,
      safetyFile: gate.safetyFile,
      counts: gate.counts,
      balances: gate.balances,
      restoredPreferencesCount: Object.keys(safeIncomingPrefs).length,
      restoredStoreId: report.metadata.store_id ?? expectedStoreId,
      darkMode: typeof safeIncomingPrefs.dark_mode === 'boolean' ? safeIncomingPrefs.dark_mode : undefined,
      dataStartDate,
      completenessStatus,
      completenessWarnings,
    };
  };

  /**
   * Launches Google Drive directly on Android so the user selects their saved backup file
   * and returns straight to Baqalaty Pro with all data & settings restored automatically.
   */
  const pickAndRestoreFromDrive = async () => {
    if (!isAvailable()) {
      throw new DriveUserError('web_unavailable', WEB_UNAVAILABLE_MESSAGE);
    }
    if (typeof plugin.pickBackupFileFromDrive !== 'function') {
      throw new DriveUserError(
        'unknown',
        'هذه النسخة من التطبيق لا تدعم فتح Google Drive المباشر. يرجى تحديث التطبيق إلى أحدث إصدار.',
      );
    }
    let picked;
    try {
      picked = await plugin.pickBackupFileFromDrive();
    } catch (err) {
      const mapped = toUserArabicDriveError(err, 'restore');
      if (mapped.kind === 'cancelled') {
        throw mapped;
      }
      throw await recordFailure(mapped, 'restore');
    }
    return restoreFromPickedFile(picked);
  };

  return {
    subscribeStatus,
    buildStatus,
    refreshStatus,
    connect,
    disconnect,
    uploadNow,
    listDailyFiles,
    listRestoreCatalog,
    findLatestValidBackup,
    inspectBackupFile,
    restoreFromCandidate,
    restoreFromPickedFile,
    pickAndRestoreFromDrive,
    mergeRemoteFileSafely,
    listConflicts,
    resolveConflict,
    triggerBackgroundSyncIfNeeded,
    pruneObsoleteDriveBackups: async () => {
      const prefs = deps.getPrefs();
      if (!prefs.google_drive_store_folder_id || !prefs.google_drive_connected) return 0;
      const storeKey = prefs.google_drive_store_key || buildStoreDriveKey(prefs);
      return runSafeRetentionPruning(prefs.google_drive_store_folder_id, storeKey, prefs.google_drive_last_file_id || '');
    },
  };
}
