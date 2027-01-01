/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import JSZip from 'jszip';
import { db, type DatabaseState } from '../db/sqlite-simulation.ts';
import type { SharedPreferences } from '../types/index.ts';
import { APP_VERSION } from '../utils/appRules.ts';
import {
  ALL_BACKUP_COLLECTIONS,
  computeSha256Hex,
  createIntegrityBackupEnvelope,
  CURRENT_BACKUP_SCHEMA_VERSION,
  executeSafeRestore,
  verifyBackupIntegrity,
  type BackupBalancesSummary,
  type BackupCountsSummary,
  type BackupIntegrityReport,
  type IntegrityBackupEnvelope,
  type SafeRestoreGateResult,
} from './backupIntegrity.ts';
import { dailyLocalSync, mergeSanitizedRestoreState } from './dailyLocalSyncService.ts';
import { setSyncPausedForRestore } from './syncService.ts';

export interface LocalBackupSafSaveResult {
  saved: boolean;
  cancelled?: boolean;
  verified?: boolean;
  uri?: string;
  displayName?: string;
  sizeBytes?: number;
  fileSha256?: string;
}

export interface LocalBackupSafPickResult {
  picked: boolean;
  cancelled?: boolean;
  uri?: string;
  displayName?: string;
  sizeBytes?: number;
  mimeType?: string;
  isZip?: boolean;
  fileSha256?: string;
  base64?: string;
  contentText?: string;
}

export interface AppSigningInfoResult {
  packageName: string;
  versionName: string;
  versionCode: number;
  sha1: string;
  sha256: string;
}

export interface LocalBackupSafPluginInterface {
  saveBackupFile(options: {
    fileName: string;
    content?: string;
    base64?: string;
    expectedSha256?: string;
    mimeType?: string;
  }): Promise<LocalBackupSafSaveResult>;
  pickBackupFile(): Promise<LocalBackupSafPickResult>;
  getAppSigningInfo(): Promise<AppSigningInfoResult>;
}

const localBackupSaf = registerPlugin<LocalBackupSafPluginInterface>('LocalBackupSaf');

/** Explicit allowlist of non-sensitive operational & printer preferences (ZERO passwords/PINs/tokens/secrets). */
const SAFE_PREFERENCE_KEYS = [
  'cloud_store_id',
  'sync_device_id',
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
  'thermal_printer',
  'thermal_printer_address',
  'barcode_source',
  'tax_registration_number',
  'vat_enabled',
] as const;

export type SafeOperationalPreferences = Partial<Pick<SharedPreferences, (typeof SAFE_PREFERENCE_KEYS)[number]>>;

export interface RescueBackupEnvelope extends IntegrityBackupEnvelope {
  appVersion: string;
  backupKind: 'rescue_transition';
  cloud_store_id: string | null;
  allCollectionCounts: Record<string, number>;
  preferences: SafeOperationalPreferences;
  totalRecords: number;
  compatibility: {
    supportedSchemaVersions: number[];
    format: 'baqalaty_rescue_json_v3';
  };
}

export interface RescueBackupOutcome {
  ok: boolean;
  cancelled?: boolean;
  verified: boolean;
  mode: 'android_saf' | 'web_download' | 'share_sheet';
  fileName: string;
  locationLabel: string;
  sizeBytes: number;
  fileSha256: string;
  dataSha256: string;
  storeId: number;
  cloudStoreId: string | null;
  createdAt: string;
  counts: BackupCountsSummary;
  allCollectionCounts: Record<string, number>;
  totalRecords: number;
  balances: BackupBalancesSummary;
  warnings: string[];
  message: string;
}

export interface RescueRestorePreview {
  valid: boolean;
  errors: string[];
  warnings: string[];
  fileName: string;
  appVersion: string | null;
  schemaVersion: number | null;
  backupKind: string | null;
  storeId: number | null;
  cloudStoreId: string | null;
  deviceId: string | null;
  createdAt: string | null;
  sha256Provided: string | null;
  sha256Computed: string | null;
  sha256Verified: boolean;
  counts: BackupCountsSummary | null;
  allCollectionCounts: Record<string, number>;
  totalRecords: number;
  balances: BackupBalancesSummary | null;
  storeMismatch: boolean;
  parsedPayload: unknown;
  preferences: SafeOperationalPreferences | null;
  report: BackupIntegrityReport;
}

export interface RescueBackupDeps {
  isNative?: boolean;
  plugin?: LocalBackupSafPluginInterface;
  getState?: () => DatabaseState;
  getPrefs?: () => SharedPreferences;
  downloadWebFile?: (fileName: string, content: string) => void;
  shareNativeFile?: (options: { fileName: string; content: string; storeId: number }) => Promise<void>;
  now?: () => Date;
}

export function buildRescueBackupFileName(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  return `BaqalatiPro_Rescue_Backup_${y}-${m}-${d}.json`;
}

export function extractSafeOperationalPreferences(prefs: Partial<SharedPreferences>): SafeOperationalPreferences {
  const out: Record<string, unknown> = {};
  for (const key of SAFE_PREFERENCE_KEYS) {
    const val = prefs[key];
    if (val !== undefined && val !== null) {
      out[key] = val;
    }
  }
  return out as SafeOperationalPreferences;
}

export function computeAllCollectionCounts(state: Partial<DatabaseState>): {
  allCollectionCounts: Record<string, number>;
  totalRecords: number;
} {
  const allCollectionCounts: Record<string, number> = {};
  let totalRecords = 0;
  for (const key of ALL_BACKUP_COLLECTIONS) {
    const count = Array.isArray(state[key]) ? state[key]!.length : 0;
    allCollectionCounts[key] = count;
    totalRecords += count;
  }
  return { allCollectionCounts, totalRecords };
}

function sanitizeStateForRescueBackup(rawState: DatabaseState): DatabaseState {
  const cloned = JSON.parse(JSON.stringify(rawState)) as DatabaseState;
  if (Array.isArray(cloned.users)) {
    cloned.users = cloned.users.map((user) => {
      if (!user || typeof user !== 'object') return user;
      return {
        ...user,
        password: '',
        pin_code: '',
      };
    });
  }
  return cloned;
}

function resolveEffectiveStoreId(state: DatabaseState, prefs: SharedPreferences, explicitStoreId?: number | null): number {
  if (typeof explicitStoreId === 'number' && Number.isInteger(explicitStoreId) && explicitStoreId > 0) {
    return explicitStoreId;
  }
  if (typeof prefs.store_id === 'number' && Number.isInteger(prefs.store_id) && prefs.store_id > 0) {
    return prefs.store_id;
  }
  const firstProductStore = state.products?.find((p) => p.store_id > 0)?.store_id;
  if (firstProductStore) return firstProductStore;
  const firstSaleStore = state.sales?.find((s) => s.store_id > 0)?.store_id;
  if (firstSaleStore) return firstSaleStore;
  const firstCustomerStore = state.customers?.find((c) => c.store_id > 0)?.store_id;
  if (firstCustomerStore) return firstCustomerStore;
  const firstUser = state.users?.find((u) => u.id > 0)?.id;
  return firstUser || 1;
}

export function translateRescueBackupError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  const upper = raw.toUpperCase();
  if (upper.includes('STORAGE_FULL') || upper.includes('ENOSPC')) {
    return 'مساحة التخزين في الهاتف ممتلئة. حرّر مساحة ثم أعد محاولة حفظ النسخة الاحتياطية.';
  }
  if (upper.includes('PERMISSION_DENIED')) {
    return 'تعذر الوصول إلى المجلد المختار. اختر مجلداً آخر مثل التنزيلات وأعد المحاولة.';
  }
  if (upper.includes('PICKER_UNAVAILABLE')) {
    return 'تعذر فتح نافذة اختيار مكان الحفظ على هذا الهاتف. استخدم خيار مشاركة النسخة الاحتياطية.';
  }
  if (upper.includes('FILE_TOO_LARGE')) {
    return 'حجم ملف النسخة الاحتياطية أكبر من الحد المسموح (64 ميجابايت).';
  }
  if (upper.includes('VERIFY_FAILED')) {
    return 'تعذر إنشاء النسخة الاحتياطية بالكامل. لم يتم تأكيد حفظ بياناتك. حاول مرة أخرى.';
  }
  if (raw.trim().length > 0 && /[\u0600-\u06FF]/.test(raw)) {
    return raw;
  }
  return 'تعذر إنشاء النسخة الاحتياطية بالكامل. لم يتم تأكيد حفظ بياناتك. حاول مرة أخرى.';
}

/**
 * Builds and internally verifies a complete offline rescue backup JSON string
 * before attempting to write it outside app storage.
 */
export async function buildAndVerifyRescueBackupPayload(params?: {
  storeId?: number | null;
  deps?: RescueBackupDeps;
}): Promise<{
  fileName: string;
  jsonContent: string;
  fileSha256: string;
  sizeBytes: number;
  envelope: RescueBackupEnvelope;
  warnings: string[];
}> {
  const deps = params?.deps;
  const getState = deps?.getState ?? (() => db.getRawState());
  const getPrefs = deps?.getPrefs ?? (() => db.getSharedPreferences());
  const now = deps?.now ? deps.now() : new Date();

  const rawState = getState();
  if (!rawState || typeof rawState !== 'object') {
    throw new Error('تعذر الوصول إلى قاعدة البيانات المحلية.');
  }
  const prefs = getPrefs();
  const storeId = resolveEffectiveStoreId(rawState, prefs, params?.storeId);
  const userId =
    typeof prefs.user_id === 'number' && Number.isInteger(prefs.user_id) && prefs.user_id > 0
      ? prefs.user_id
      : storeId;
  const deviceId = (prefs.sync_device_id && prefs.sync_device_id.trim()) || 'local-rescue-device';
  const sanitizedState = sanitizeStateForRescueBackup(rawState);

  const baseEnvelope = await createIntegrityBackupEnvelope({
    state: sanitizedState,
    store_id: storeId,
    user_id: userId,
    device_id: deviceId,
    createdAt: now.toISOString(),
  });

  const { allCollectionCounts, totalRecords } = computeAllCollectionCounts(sanitizedState);
  const safePrefs = extractSafeOperationalPreferences(prefs);

  const envelope: RescueBackupEnvelope = {
    ...baseEnvelope,
    appVersion: APP_VERSION,
    backupKind: 'rescue_transition',
    cloud_store_id: prefs.cloud_store_id?.trim() || null,
    allCollectionCounts,
    preferences: safePrefs,
    totalRecords,
    compatibility: {
      supportedSchemaVersions: [1, 2, 3],
      format: 'baqalaty_rescue_json_v3',
    },
  };

  const jsonContent = JSON.stringify(envelope, null, 2);
  if (!jsonContent || jsonContent.length < 10) {
    throw new Error('VERIFY_FAILED: Generated rescue backup JSON is empty');
  }

  const sizeBytes = new TextEncoder().encode(jsonContent).byteLength;
  const fileSha256 = await computeSha256Hex(jsonContent);

  // Mandatory self-read-back & structural + SHA-256 verification before returning
  let parsedBack: unknown;
  try {
    parsedBack = JSON.parse(jsonContent);
  } catch {
    throw new Error('VERIFY_FAILED: Generated rescue backup JSON is unreadable');
  }
  const check = await verifyBackupIntegrity(parsedBack, {
    expectedStoreId: storeId,
    requireMetadata: true,
    requireSha256: true,
    allowOrphanHistoricalRefs: true,
    allowDuplicateQuickProducts: true,
  });
  if (!check.valid || !check.sha256Verified) {
    throw new Error(check.error || 'VERIFY_FAILED: فشل التحقق من سلامة وبصمة النسخة الاحتياطية.');
  }

  // Ensure every single collection count matches source state exactly
  const backState = check.state as Partial<DatabaseState>;
  for (const key of ALL_BACKUP_COLLECTIONS) {
    const srcLen = Array.isArray(sanitizedState[key]) ? sanitizedState[key]!.length : 0;
    const dstLen = Array.isArray(backState[key]) ? backState[key]!.length : 0;
    if (srcLen !== dstLen) {
      throw new Error(`VERIFY_FAILED: اختلاف عدد السجلات في جدول ${key} (${srcLen} ≠ ${dstLen}).`);
    }
  }

  // Ensure non-empty source DB never exports zero total records
  const sourceHasData = Object.values(allCollectionCounts).some((n) => n > 0);
  if (sourceHasData && totalRecords === 0) {
    throw new Error('VERIFY_FAILED: تعذر تأكيد تصدير بيانات المتجر.');
  }

  return {
    fileName: buildRescueBackupFileName(now),
    jsonContent,
    fileSha256,
    sizeBytes,
    envelope,
    warnings: check.warnings,
  };
}

/**
 * Full offline rescue backup flow:
 * - On Android: saves via Storage Access Framework (outside app storage) with native read-back SHA-256 check.
 * - On Web: triggers offline file download after full verification.
 */
export async function createAndSaveRescueBackup(params?: {
  storeId?: number | null;
  deps?: RescueBackupDeps;
}): Promise<RescueBackupOutcome> {
  const deps = params?.deps;
  const isNative = deps?.isNative !== undefined ? deps.isNative : Capacitor.isNativePlatform();
  const plugin = deps?.plugin ?? localBackupSaf;

  const built = await buildAndVerifyRescueBackupPayload(params);

  if (isNative) {
    const saveRes = await plugin.saveBackupFile({
      fileName: built.fileName,
      content: built.jsonContent,
      expectedSha256: built.fileSha256,
      mimeType: 'application/json',
    });

    if (saveRes.cancelled) {
      return {
        ok: false,
        cancelled: true,
        verified: false,
        mode: 'android_saf',
        fileName: built.fileName,
        locationLabel: '',
        sizeBytes: built.sizeBytes,
        fileSha256: built.fileSha256,
        dataSha256: built.envelope.sha256,
        storeId: built.envelope.store_id,
        cloudStoreId: built.envelope.cloud_store_id,
        createdAt: built.envelope.createdAt,
        counts: built.envelope.counts,
        allCollectionCounts: built.envelope.allCollectionCounts,
        totalRecords: built.envelope.totalRecords,
        balances: built.envelope.balances,
        warnings: built.warnings,
        message: 'تم إلغاء اختيار مكان الحفظ. لم يتم تأكيد حفظ النسخة الاحتياطية بعد.',
      };
    }

    if (!saveRes.saved || !saveRes.verified || !saveRes.sizeBytes || saveRes.sizeBytes <= 0) {
      throw new Error('تعذر إنشاء النسخة الاحتياطية بالكامل. لم يتم تأكيد حفظ بياناتك. حاول مرة أخرى.');
    }

    if (saveRes.fileSha256 && saveRes.fileSha256.toLowerCase() !== built.fileSha256.toLowerCase()) {
      throw new Error('VERIFY_FAILED: عدم تطابق بصمة الملف المحفوظ مع النسخة الأصلية.');
    }

    const finalName = saveRes.displayName || built.fileName;
    return {
      ok: true,
      verified: true,
      mode: 'android_saf',
      fileName: finalName,
      locationLabel: `خارج التطبيق (${finalName})`,
      sizeBytes: saveRes.sizeBytes,
      fileSha256: saveRes.fileSha256 || built.fileSha256,
      dataSha256: built.envelope.sha256,
      storeId: built.envelope.store_id,
      cloudStoreId: built.envelope.cloud_store_id,
      createdAt: built.envelope.createdAt,
      counts: built.envelope.counts,
      allCollectionCounts: built.envelope.allCollectionCounts,
      totalRecords: built.envelope.totalRecords,
      balances: built.envelope.balances,
      warnings: built.warnings,
      message: 'تم إنشاء النسخة الاحتياطية بنجاح. احتفظ بالملف في مكان آمن قبل الانتقال إلى الإصدار الجديد.',
    };
  }

  // Web fallback
  if (deps?.downloadWebFile) {
    deps.downloadWebFile(built.fileName, built.jsonContent);
  } else if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    const blob = new Blob([built.jsonContent], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = built.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  } else {
    throw new Error('تعذر تنزيل ملف النسخة الاحتياطية في هذه البيئة.');
  }

  return {
    ok: true,
    verified: true,
    mode: 'web_download',
    fileName: built.fileName,
    locationLabel: `تنزيلات الجهاز (${built.fileName})`,
    sizeBytes: built.sizeBytes,
    fileSha256: built.fileSha256,
    dataSha256: built.envelope.sha256,
    storeId: built.envelope.store_id,
    cloudStoreId: built.envelope.cloud_store_id,
    createdAt: built.envelope.createdAt,
    counts: built.envelope.counts,
    allCollectionCounts: built.envelope.allCollectionCounts,
    totalRecords: built.envelope.totalRecords,
    balances: built.envelope.balances,
    warnings: built.warnings,
    message: 'تم إنشاء النسخة الاحتياطية بنجاح. احتفظ بالملف في مكان آمن قبل الانتقال إلى الإصدار الجديد.',
  };
}

/**
 * Shares the verified v3 rescue backup JSON via Android share sheet (or Web download fallback).
 */
export async function shareVerifiedRescueBackup(params?: {
  storeId?: number | null;
  deps?: RescueBackupDeps;
}): Promise<RescueBackupOutcome> {
  const deps = params?.deps;
  const isNative = deps?.isNative !== undefined ? deps.isNative : Capacitor.isNativePlatform();
  const built = await buildAndVerifyRescueBackupPayload(params);

  if (deps?.shareNativeFile) {
    await deps.shareNativeFile({
      fileName: built.fileName,
      content: built.jsonContent,
      storeId: built.envelope.store_id,
    });
  } else if (isNative) {
    const tempPath = `rescue/${built.fileName}`;
    const utf8Bytes = new TextEncoder().encode(built.jsonContent);
    const chunks: string[] = [];
    for (let i = 0; i < utf8Bytes.length; i += 0x8000) {
      chunks.push(String.fromCharCode(...utf8Bytes.subarray(i, i + 0x8000)));
    }
    const base64Data = btoa(chunks.join(''));
    const written = await Filesystem.writeFile({
      path: tempPath,
      data: base64Data,
      directory: Directory.Cache,
      recursive: true,
    });
    await Share.share({
      title: 'نسخة إنقاذ بقالتي برو الاحتياطية',
      text: `نسخة بيانات المتجر #${built.envelope.store_id} — احتفظ بهذا الملف قبل التحديث`,
      files: [written.uri],
      dialogTitle: 'مشاركة / حفظ النسخة الاحتياطية خارج التطبيق',
    });
  } else {
    return createAndSaveRescueBackup(params);
  }

  return {
    ok: true,
    verified: true,
    mode: 'share_sheet',
    fileName: built.fileName,
    locationLabel: 'تم تجهيز النسخة ومشاركتها عبر التطبيق المختار',
    sizeBytes: built.sizeBytes,
    fileSha256: built.fileSha256,
    dataSha256: built.envelope.sha256,
    storeId: built.envelope.store_id,
    cloudStoreId: built.envelope.cloud_store_id,
    createdAt: built.envelope.createdAt,
    counts: built.envelope.counts,
    allCollectionCounts: built.envelope.allCollectionCounts,
    totalRecords: built.envelope.totalRecords,
    balances: built.envelope.balances,
    warnings: built.warnings,
    message: 'تم إنشاء النسخة الاحتياطية بنجاح وتجهيزها للمشاركة. تأكد من حفظها في مكان آمن قبل إزالة التطبيق.',
  };
}

/**
 * Picks a backup file via Android SAF (`ACTION_OPEN_DOCUMENT`) so Scoped Storage restores work reliably.
 */
export async function pickBackupFileViaSaf(deps?: Pick<RescueBackupDeps, 'isNative' | 'plugin'>): Promise<{
  cancelled: boolean;
  fileName?: string;
  parsed?: unknown;
}> {
  const isNative = deps?.isNative !== undefined ? deps.isNative : Capacitor.isNativePlatform();
  const plugin = deps?.plugin ?? localBackupSaf;
  if (!isNative) {
    return { cancelled: true };
  }
  const picked = await plugin.pickBackupFile();
  if (picked.cancelled || !picked.picked) {
    return { cancelled: true };
  }
  const fileName = picked.displayName || 'backup.json';
  if (picked.isZip) {
    if (!picked.base64) throw new Error('ملف ZIP المختار فارغ أو تعذرت قراءته.');
    const zip = await JSZip.loadAsync(picked.base64, { base64: true });
    const entry = zip.file('grocery_pos_database.json');
    if (!entry) throw new Error('ملف ZIP لا يحتوي على قاعدة بيانات صالحة.');
    const text = await entry.async('text');
    return { cancelled: false, fileName, parsed: JSON.parse(text) };
  }
  if (!picked.contentText || !picked.contentText.trim()) {
    throw new Error('الملف المختار فارغ أو غير قابل للقراءة.');
  }
  return { cancelled: false, fileName, parsed: JSON.parse(picked.contentText) };
}

/**
 * Inspects & validates ANY supported backup file (`.json` rescue/v1/v2/v3 or `.zip` local backup)
 * BEFORE touching the active database, producing a clear preview summary for user confirmation.
 */
export async function inspectRescueBackupPayload(params: {
  rawPayload: unknown;
  fileName: string;
  expectedStoreId?: number;
  expectedCloudStoreId?: string | null;
}): Promise<RescueRestorePreview> {
  const envelope =
    params.rawPayload && typeof params.rawPayload === 'object' && !Array.isArray(params.rawPayload)
      ? (params.rawPayload as Record<string, unknown>)
      : null;

  const report = await verifyBackupIntegrity(params.rawPayload, {
    expectedStoreId: params.expectedStoreId,
    allowLegacyWithoutSchemaVersion: true,
    allowOrphanHistoricalRefs: true,
    allowDuplicateQuickProducts: true,
    includeAccountingAudit: true,
  });

  const errors = [...report.errors];
  const warnings = [...report.warnings];

  const backupCloudId =
    envelope && typeof envelope.cloud_store_id === 'string' && envelope.cloud_store_id.trim()
      ? envelope.cloud_store_id.trim()
      : null;

  let storeMismatch = false;
  if (
    params.expectedStoreId !== undefined &&
    report.metadata.store_id !== null &&
    report.metadata.store_id !== params.expectedStoreId
  ) {
    storeMismatch = true;
  }
  if (
    params.expectedCloudStoreId &&
    backupCloudId &&
    params.expectedCloudStoreId.trim() !== backupCloudId
  ) {
    storeMismatch = true;
    errors.push('النسخة الاحتياطية تخص حساب متجر سحابي مختلف ولا تطابق المتجر الحالي.');
  }

  // If schema is newer than supported, flag cleanly
  if (
    typeof report.schemaVersion === 'number' &&
    report.schemaVersion > CURRENT_BACKUP_SCHEMA_VERSION
  ) {
    errors.push(
      `هذه النسخة الاحتياطية من إصدار أحدث (${report.schemaVersion}) غير مدعوم في هذا الإصدار. حدّث التطبيق أولاً.`,
    );
  }

  const allCollectionCounts = report.state
    ? computeAllCollectionCounts(report.state).allCollectionCounts
    : {};
  const totalRecords = Object.values(allCollectionCounts).reduce((a, b) => a + b, 0);

  const safePrefs =
    envelope && envelope.preferences && typeof envelope.preferences === 'object' && !Array.isArray(envelope.preferences)
      ? extractSafeOperationalPreferences(envelope.preferences as Partial<SharedPreferences>)
      : null;

  return {
    valid: report.valid && errors.length === 0,
    errors,
    warnings,
    fileName: params.fileName,
    appVersion: envelope && typeof envelope.appVersion === 'string' ? envelope.appVersion : null,
    schemaVersion: report.schemaVersion,
    backupKind: envelope && typeof envelope.backupKind === 'string' ? envelope.backupKind : null,
    storeId: report.metadata.store_id,
    cloudStoreId: backupCloudId,
    deviceId: report.metadata.device_id,
    createdAt: report.metadata.createdAt,
    sha256Provided: report.sha256Provided,
    sha256Computed: report.sha256Computed,
    sha256Verified: report.sha256Verified,
    counts: report.counts || null,
    allCollectionCounts,
    totalRecords,
    balances: report.balances || null,
    storeMismatch,
    parsedPayload: params.rawPayload,
    preferences: safePrefs,
    report,
  };
}

/**
 * Safely executes the verified restore with pre-restore safety snapshot, atomic swap,
 * post-restore balance & count verification, rollback on failure, and non-sensitive prefs restore.
 */
export async function executeRescueRestoreFromPreview(params: {
  preview: RescueRestorePreview;
  expectedStoreId?: number;
}): Promise<SafeRestoreGateResult> {
  if (!params.preview.valid) {
    throw new Error(params.preview.errors[0] || 'لا يمكن استعادة هذه النسخة لأنها تالفة أو غير متوافقة.');
  }
  const result = await executeSafeRestore({
    rawPayload: params.preview.parsedPayload,
    expectedStoreId: params.expectedStoreId,
    verifyOptions: {
      allowLegacyWithoutSchemaVersion: true,
      allowOrphanHistoricalRefs: true,
      allowDuplicateQuickProducts: true,
    },
    getCurrentState: () => db.getRawState(),
    mergeState: (snapshot, candidate) => mergeSanitizedRestoreState(snapshot, candidate),
    saveSafetySnapshot: (snapshot) => dailyLocalSync.savePreRestoreSafetySnapshot(snapshot),
    applyAtomicRestore: (nextState) => db.replaceStateAtomic(nextState),
    rollbackAtomicRestore: (prevState) => db.replaceStateAtomic(prevState),
    setWritesPaused: (paused) => db.setWritesPausedForRestore(paused),
    setSyncPaused: (paused) => setSyncPausedForRestore(paused),
  });

  if (params.preview.preferences) {
    const safeToRestore: Partial<SharedPreferences> = { ...params.preview.preferences };
    // Never overwrite device identity or active linked cloud account blindly
    delete safeToRestore.sync_device_id;
    delete safeToRestore.cloud_store_id;
    db.saveSharedPreferences(safeToRestore);
  }

  return result;
}
