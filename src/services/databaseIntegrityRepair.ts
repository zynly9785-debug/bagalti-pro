/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DatabaseState } from '../db/sqlite-simulation.ts';
import {
  ALL_BACKUP_COLLECTIONS,
  canonicalizeForChecksum,
  computeBackupBalances,
  computeBackupCounts,
  computeSha256Hex,
  validateBackupStructureSync,
  type BackupBalancesSummary,
  type BackupCountsSummary,
} from './backupIntegrity.ts';

export type DuplicateClassification = 'identical_shortcut' | 'identical_record' | 'conflicting_data';

export interface DuplicateGroupFinding {
  collection: keyof DatabaseState;
  key: string;
  count: number;
  classification: DuplicateClassification;
  indices: number[];
  records: Array<Record<string, unknown>>;
  reasonAr: string;
}

export interface DatabaseIntegrityAuditReport {
  checkedAt: string;
  valid: boolean;
  totalDuplicateGroups: number;
  totalExtraDuplicateRows: number;
  safeRepairableGroups: DuplicateGroupFinding[];
  unresolvedConflicts: DuplicateGroupFinding[];
  validationErrors: string[];
  validationWarnings: string[];
  counts: BackupCountsSummary;
  balances: BackupBalancesSummary;
  summaryAr: string;
}

export interface ArchivedDuplicateRecord {
  collection: keyof DatabaseState;
  key: string;
  classification: Exclude<DuplicateClassification, 'conflicting_data'>;
  archivedAt: string;
  reasonAr: string;
  keptRecord: Record<string, unknown>;
  archivedRecord: Record<string, unknown>;
}

export interface SafeRepairPlan {
  hasChanges: boolean;
  canPassPreUploadValidation: boolean;
  repairedState: DatabaseState;
  archivedDuplicates: ArchivedDuplicateRecord[];
  unresolvedConflicts: DuplicateGroupFinding[];
  countsBefore: BackupCountsSummary;
  countsAfter: BackupCountsSummary;
  balancesBefore: BackupBalancesSummary;
  balancesAfter: BackupBalancesSummary;
  financialBalancesPreserved: boolean;
  postRepairErrors: string[];
  postRepairWarnings: string[];
}

export interface PreRepairBackupMeta {
  backupKey: string;
  createdAt: string;
  sha256: string;
  bytes: number;
}

export interface SafeRepairExecutionResult {
  applied: boolean;
  rolledBack: boolean;
  preRepairBackup: PreRepairBackupMeta | null;
  auditBefore: DatabaseIntegrityAuditReport;
  archivedCount: number;
  archivedDuplicates: ArchivedDuplicateRecord[];
  unresolvedConflicts: DuplicateGroupFinding[];
  postRepairValid: boolean;
  postRepairErrors: string[];
  financialBalancesPreserved: boolean;
  messageAr: string;
}

const IGNORED_EQUALITY_KEYS = new Set(['_sync_updated_at', 'updated_at', 'sync_id']);
export const PRE_REPAIR_BACKUP_PREFIX = 'bagalti_pre_repair_backup_';
export const REPAIR_ARCHIVE_STORAGE_KEY = 'bagalti_integrity_repair_archive_v1';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parsePositiveInt(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

export function getCanonicalCollectionKey(
  collection: keyof DatabaseState,
  row: Record<string, unknown>,
): string | null {
  if (collection === 'quick_products') {
    const sid = parsePositiveInt(row.store_id);
    const pid = parsePositiveInt(row.product_id);
    return sid && pid ? `${sid}:${pid}` : null;
  }
  if (collection === 'sync_tombstones') {
    const sid = parsePositiveInt(row.store_id);
    const ent = typeof row.entity === 'string' ? row.entity.trim() : '';
    const syncId = typeof row.sync_id === 'string' ? row.sync_id.trim() : '';
    return sid && ent && syncId ? `${sid}:${ent}:${syncId}` : null;
  }
  const v = row.id;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string' && v.trim() !== '') return v.trim();
  return null;
}

function recordContentFingerprint(row: Record<string, unknown>): string {
  const filtered: Record<string, unknown> = {};
  for (const key of Object.keys(row).sort()) {
    if (IGNORED_EQUALITY_KEYS.has(key)) continue;
    filtered[key] = row[key];
  }
  return canonicalizeForChecksum(filtered);
}

function recordTimestampMs(row: Record<string, unknown>): number {
  const raw = row._sync_updated_at ?? row.updated_at ?? row.created_at ?? '';
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function pickCanonicalIndex(rows: Array<Record<string, unknown>>): number {
  let bestIdx = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const curr = rows[i];
    const best = rows[bestIdx];
    const currTs = recordTimestampMs(curr);
    const bestTs = recordTimestampMs(best);
    if (currTs > bestTs) {
      bestIdx = i;
      continue;
    }
    if (currTs === bestTs) {
      const currHasSync = typeof curr.sync_id === 'string' && curr.sync_id.trim().length > 0;
      const bestHasSync = typeof best.sync_id === 'string' && best.sync_id.trim().length > 0;
      if (currHasSync && !bestHasSync) {
        bestIdx = i;
      } else if (currHasSync && bestHasSync && String(curr.sync_id).localeCompare(String(best.sync_id)) < 0) {
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

function cloneState<T>(state: T): T {
  return JSON.parse(JSON.stringify(state)) as T;
}

function balancesMatch(before: BackupBalancesSummary, after: BackupBalancesSummary): boolean {
  const eps = 0.005;
  return (
    Math.abs(before.totalSalesAmount - after.totalSalesAmount) <= eps &&
    Math.abs(before.totalSalesPaid - after.totalSalesPaid) <= eps &&
    Math.abs(before.totalSalesRemaining - after.totalSalesRemaining) <= eps &&
    Math.abs(before.totalPaymentsAmount - after.totalPaymentsAmount) <= eps &&
    Math.abs(before.totalExpensesAmount - after.totalExpensesAmount) <= eps &&
    Math.abs(before.totalReturnsAmount - after.totalReturnsAmount) <= eps &&
    Math.abs(before.totalCustomerDebt - after.totalCustomerDebt) <= eps
  );
}

/**
 * Exhaustive read-only diagnostic audit across ALL 20 collections in DatabaseState.
 * Never mutates, deletes, or suppresses validation errors.
 */
export function auditDatabaseState(
  state: DatabaseState,
  expectedStoreId?: number,
): DatabaseIntegrityAuditReport {
  const checkedAt = new Date().toISOString();
  const safeRepairableGroups: DuplicateGroupFinding[] = [];
  const unresolvedConflicts: DuplicateGroupFinding[] = [];
  let totalExtraDuplicateRows = 0;

  for (const collection of ALL_BACKUP_COLLECTIONS) {
    const rawList = (state[collection] as unknown[]) || [];
    if (!Array.isArray(rawList) || rawList.length === 0) continue;

    const grouped = new Map<string, { indices: number[]; records: Array<Record<string, unknown>> }>();
    for (let i = 0; i < rawList.length; i += 1) {
      const item = rawList[i];
      if (!isPlainRecord(item)) continue;
      const key = getCanonicalCollectionKey(collection, item);
      if (!key) continue;
      const existing = grouped.get(key);
      if (existing) {
        existing.indices.push(i);
        existing.records.push(cloneState(item));
      } else {
        grouped.set(key, { indices: [i], records: [cloneState(item)] });
      }
    }

    for (const [key, group] of grouped) {
      if (group.records.length <= 1) continue;
      totalExtraDuplicateRows += group.records.length - 1;

      if (collection === 'quick_products') {
        safeRepairableGroups.push({
          collection,
          key,
          count: group.records.length,
          classification: 'identical_shortcut',
          indices: group.indices,
          records: group.records,
          reasonAr: `اختصار صنف سريع مكرر (${key}) يمثل نفس المنتج داخل نفس المتجر دون أي أثر مالي.`,
        });
        continue;
      }

      const firstFp = recordContentFingerprint(group.records[0]);
      const allIdentical = group.records.slice(1).every((rec) => recordContentFingerprint(rec) === firstFp);

      if (allIdentical) {
        safeRepairableGroups.push({
          collection,
          key,
          count: group.records.length,
          classification: 'identical_record',
          indices: group.indices,
          records: group.records,
          reasonAr: `نسخ متطابقة تماماً للمعرّف (${key}) في الجدول ${collection}.`,
        });
      } else {
        unresolvedConflicts.push({
          collection,
          key,
          count: group.records.length,
          classification: 'conflicting_data',
          indices: group.indices,
          records: group.records,
          reasonAr: `تعارض فعلي: المعرّف (${key}) مكرر في ${collection} ببيانات مختلفة — لن يُحذف أو يُستبدل تلقائياً.`,
        });
      }
    }
  }

  const validation = validateBackupStructureSync(state, {
    expectedStoreId,
    allowOrphanHistoricalRefs: true,
  });

  const totalDuplicateGroups = safeRepairableGroups.length + unresolvedConflicts.length;
  let summaryAr: string;
  if (validation.valid && totalDuplicateGroups === 0) {
    summaryAr = 'قاعدة البيانات سليمة بالكامل ولا توجد معرّفات مكررة في أي جدول.';
  } else if (totalDuplicateGroups > 0 && unresolvedConflicts.length === 0) {
    summaryAr = `تم رصد ${totalDuplicateGroups} معرّف مكرر متطابق (${totalExtraDuplicateRows} سجل زائد) يمكن دمجها بأمان مع حفظ نسخة احتياطية وأرشيف كامل قبل الإصلاح.`;
  } else if (unresolvedConflicts.length > 0) {
    summaryAr = `تم رصد ${unresolvedConflicts.length} تعارض بيانات مختلف يحتاج مراجعة يدوية (لن يُحذف تلقائياً) و${safeRepairableGroups.length} تكرار متطابق آمن.`;
  } else {
    summaryAr = `رُصدت مشكلات هيكلية في التحقق المسبق: ${validation.errors[0] || 'خطأ غير معروف'}`;
  }

  return {
    checkedAt,
    valid: validation.valid && totalDuplicateGroups === 0,
    totalDuplicateGroups,
    totalExtraDuplicateRows,
    safeRepairableGroups,
    unresolvedConflicts,
    validationErrors: validation.errors,
    validationWarnings: validation.warnings,
    counts: computeBackupCounts(state),
    balances: computeBackupBalances(state),
    summaryAr,
  };
}

/**
 * Builds a non-destructive repair plan:
 * - Never deletes or overwrites conflicting_data records.
 * - Keeps one canonical record for identical shortcuts / identical duplicates.
 * - Archives every deduplicated raw record in archivedDuplicates for full auditability.
 * - Verifies exact financial balance parity and strict post-repair validation.
 */
export function planSafeDatabaseRepair(
  state: DatabaseState,
  options?: { expectedStoreId?: number; nowIso?: string },
): SafeRepairPlan {
  const nowIso = options?.nowIso || new Date().toISOString();
  const audit = auditDatabaseState(state, options?.expectedStoreId);
  const repaired = cloneState(state);
  const archivedDuplicates: ArchivedDuplicateRecord[] = [];
  const countsBefore = computeBackupCounts(state);
  const balancesBefore = computeBackupBalances(state);

  const safeByCollection = new Map<keyof DatabaseState, Set<string>>();
  for (const group of audit.safeRepairableGroups) {
    let set = safeByCollection.get(group.collection);
    if (!set) {
      set = new Set<string>();
      safeByCollection.set(group.collection, set);
    }
    set.add(group.key);
  }

  for (const [collection, keysToDedupe] of safeByCollection) {
    const rawList = (repaired[collection] as unknown[]) || [];
    if (!Array.isArray(rawList)) continue;

    const bucketed = new Map<string, Array<{ idx: number; row: Record<string, unknown> }>>();
    for (let i = 0; i < rawList.length; i += 1) {
      const item = rawList[i];
      if (!isPlainRecord(item)) continue;
      const key = getCanonicalCollectionKey(collection, item);
      if (!key || !keysToDedupe.has(key)) continue;
      const list = bucketed.get(key);
      if (list) list.push({ idx: i, row: item });
      else bucketed.set(key, [{ idx: i, row: item }]);
    }

    const indicesToArchive = new Set<number>();
    for (const [key, items] of bucketed) {
      if (items.length <= 1) continue;
      const canonicalPos = pickCanonicalIndex(items.map((x) => x.row));
      const keptRecord = cloneState(items[canonicalPos].row);
      const classification: Exclude<DuplicateClassification, 'conflicting_data'> =
        collection === 'quick_products' ? 'identical_shortcut' : 'identical_record';
      const reasonAr =
        collection === 'quick_products'
          ? `توحيد اختصار الصنف السريع المكرر (${key}) مع حفظ السجل الأصلي في الأرشيف دون المساس بالمنتج أو البيانات المالية.`
          : `توحيد نسخ متطابقة تماماً للمعرّف (${key}) في ${collection} مع حفظ السجل في الأرشيف.`;

      items.forEach((entry, pos) => {
        if (pos === canonicalPos) return;
        indicesToArchive.add(entry.idx);
        archivedDuplicates.push({
          collection,
          key,
          classification,
          archivedAt: nowIso,
          reasonAr,
          keptRecord,
          archivedRecord: cloneState(entry.row),
        });
      });
    }

    if (indicesToArchive.size > 0) {
      const filtered = rawList.filter((_, i) => !indicesToArchive.has(i));
      (repaired as unknown as Record<string, unknown>)[collection] = filtered;
    }
  }

  const countsAfter = computeBackupCounts(repaired);
  const balancesAfter = computeBackupBalances(repaired);
  const financialBalancesPreserved = balancesMatch(balancesBefore, balancesAfter);

  const postCheck = validateBackupStructureSync(repaired, {
    expectedStoreId: options?.expectedStoreId,
    allowOrphanHistoricalRefs: true,
  });

  return {
    hasChanges: archivedDuplicates.length > 0,
    canPassPreUploadValidation: postCheck.valid && financialBalancesPreserved,
    repairedState: repaired,
    archivedDuplicates,
    unresolvedConflicts: audit.unresolvedConflicts,
    countsBefore,
    countsAfter,
    balancesBefore,
    balancesAfter,
    financialBalancesPreserved,
    postRepairErrors: postCheck.errors,
    postRepairWarnings: postCheck.warnings,
  };
}

/**
 * Executes safe non-destructive repair with:
 * 1) Mandatory pre-repair local backup snapshot (with SHA-256 checksum).
 * 2) Strict financial parity check BEFORE writing.
 * 3) Atomic SQLite transaction (BEGIN/COMMIT/ROLLBACK) with automatic rollback on any failure.
 * 4) Full archiving of deduplicated rows (never silently dropped).
 */
export async function executeSafeRepairWithBackup(params: {
  getState: () => DatabaseState;
  expectedStoreId?: number;
  applyAtomicState: (nextState: DatabaseState) => Promise<void>;
  rollbackAtomicState: (previousState: DatabaseState) => Promise<void>;
  savePreRepairBackup: (payload: { key: string; json: string; sha256: string; createdAt: string }) => Promise<void>;
  saveArchiveRecords?: (entries: ArchivedDuplicateRecord[]) => Promise<void>;
  now?: Date;
}): Promise<SafeRepairExecutionResult> {
  const now = params.now || new Date();
  const nowIso = now.toISOString();
  const beforeState = cloneState(params.getState());
  const auditBefore = auditDatabaseState(beforeState, params.expectedStoreId);
  const plan = planSafeDatabaseRepair(beforeState, {
    expectedStoreId: params.expectedStoreId,
    nowIso,
  });

  if (!plan.hasChanges) {
    return {
      applied: false,
      rolledBack: false,
      preRepairBackup: null,
      auditBefore,
      archivedCount: 0,
      archivedDuplicates: [],
      unresolvedConflicts: plan.unresolvedConflicts,
      postRepairValid: auditBefore.valid,
      postRepairErrors: auditBefore.validationErrors,
      financialBalancesPreserved: true,
      messageAr:
        plan.unresolvedConflicts.length > 0
          ? `تم إيقاف الإصلاح التلقائي لحماية بياناتك: يوجد ${plan.unresolvedConflicts.length} تعارض ببيانات مختلفة يحتاج مراجعة يدوية.`
          : 'لا توجد تكرارات متطابقة تحتاج إصلاحاً.',
    };
  }

  if (!plan.financialBalancesPreserved) {
    return {
      applied: false,
      rolledBack: false,
      preRepairBackup: null,
      auditBefore,
      archivedCount: 0,
      archivedDuplicates: [],
      unresolvedConflicts: plan.unresolvedConflicts,
      postRepairValid: false,
      postRepairErrors: ['تغيرت الأرصدة المالية أثناء محاكاة الإصلاح؛ تم إلغاء العملية لحماية البيانات.'],
      financialBalancesPreserved: false,
      messageAr: 'تم إلغاء الإصلاح لحماية بياناتك لأن فحص التوازن المالي لم يتطابق.',
    };
  }

  // Step 1: Mandatory pre-repair full local backup snapshot with SHA-256 checksum.
  const backupJson = JSON.stringify({
    app: 'بقالتي برو',
    kind: 'pre_repair_local_backup',
    createdAt: nowIso,
    store_id: params.expectedStoreId ?? null,
    state: beforeState,
  });
  const sha256 = await computeSha256Hex(backupJson);
  const bytes = new TextEncoder().encode(backupJson).byteLength;
  const backupKey = `${PRE_REPAIR_BACKUP_PREFIX}${nowIso.replace(/[:.]/g, '-')}`;

  await params.savePreRepairBackup({
    key: backupKey,
    json: backupJson,
    sha256,
    createdAt: nowIso,
  });

  const preRepairBackup: PreRepairBackupMeta = {
    backupKey,
    createdAt: nowIso,
    sha256,
    bytes,
  };

  // Step 2: Atomic transactional apply with automatic Rollback on any error or parity failure.
  try {
    await params.applyAtomicState(plan.repairedState);

    // Post-apply strict verification on the actual persisted state.
    const liveAfter = params.getState();
    const afterBalances = computeBackupBalances(liveAfter);
    const liveBalancesOk = balancesMatch(plan.balancesBefore, afterBalances);
    const postAudit = auditDatabaseState(liveAfter, params.expectedStoreId);
    const coreCountsOk =
      postAudit.counts.products >= plan.countsBefore.products &&
      postAudit.counts.customers >= plan.countsBefore.customers &&
      postAudit.counts.sales >= plan.countsBefore.sales &&
      postAudit.counts.sale_items >= plan.countsBefore.sale_items &&
      postAudit.counts.returns >= plan.countsBefore.returns &&
      postAudit.counts.expenses >= plan.countsBefore.expenses &&
      postAudit.counts.customer_payments >= plan.countsBefore.customer_payments;

    if (!liveBalancesOk || !coreCountsOk) {
      await params.rollbackAtomicState(beforeState);
      return {
        applied: false,
        rolledBack: true,
        preRepairBackup,
        auditBefore,
        archivedCount: 0,
        archivedDuplicates: [],
        unresolvedConflicts: plan.unresolvedConflicts,
        postRepairValid: false,
        postRepairErrors: ['فشل التحقق البعدي من توازن الأرصدة أو عدد السجلات؛ تمت استعادة الحالة السابقة (Rollback).'],
        financialBalancesPreserved: liveBalancesOk,
        messageAr: 'تعذر اعتماد الإصلاح؛ تمت إعادة قاعدة البيانات لحالتها السابقة تلقائياً (Rollback).',
      };
    }

    if (params.saveArchiveRecords && plan.archivedDuplicates.length > 0) {
      await params.saveArchiveRecords(plan.archivedDuplicates);
    }

    const messageAr =
      plan.unresolvedConflicts.length > 0
        ? `تم توحيد ${plan.archivedDuplicates.length} سجل مكرر متطابق وحفظها في الأرشيف مع نسخة احتياطية محلية، وبقي ${plan.unresolvedConflicts.length} تعارض مختلف دون مساس به.`
        : `تم إصلاح ${plan.archivedDuplicates.length} سجل مكرر متطابق بأمان وحفظ نسخة احتياطية محلية وأرشيف كامل، والتحقق من سلامة جميع المنتجات والأرصدة المالية.`;

    return {
      applied: true,
      rolledBack: false,
      preRepairBackup,
      auditBefore,
      archivedCount: plan.archivedDuplicates.length,
      archivedDuplicates: plan.archivedDuplicates,
      unresolvedConflicts: plan.unresolvedConflicts,
      postRepairValid: postAudit.valid,
      postRepairErrors: postAudit.validationErrors,
      financialBalancesPreserved: liveBalancesOk,
      messageAr,
    };
  } catch (err) {
    await params.rollbackAtomicState(beforeState).catch(() => undefined);
    const detail = err instanceof Error ? err.message : 'خطأ غير متوقع أثناء كتابة SQLite';
    return {
      applied: false,
      rolledBack: true,
      preRepairBackup,
      auditBefore,
      archivedCount: 0,
      archivedDuplicates: [],
      unresolvedConflicts: plan.unresolvedConflicts,
      postRepairValid: false,
      postRepairErrors: [detail],
      financialBalancesPreserved: true,
      messageAr: `فشلت المعاملة وتَم التراجع التلقائي (Rollback) لحماية بياناتك: ${detail}`,
    };
  }
}
