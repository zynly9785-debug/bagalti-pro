import React, { useEffect, useRef, useState } from 'react';
import {
  Cloud,
  CloudOff,
  RefreshCw,
  Upload,
  Download,
  Unlink,
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  ShieldCheck,
  X,
  ArrowRight,
  Info,
} from 'lucide-react';
import { googleDriveBackup } from '../../services/googleDriveBackupInstance.ts';
import {
  toUserArabicDriveError,
  type DriveRestoreCandidate,
  type DriveRestoreCatalogItem,
  type DriveSyncStateSnapshot,
} from '../../services/googleDriveBackupService.ts';
import type {
  DriveBackupFileSummary,
  DriveConflictRecord,
} from '../../types/index.ts';
import { WEB_UNAVAILABLE_MESSAGE } from '../../services/googleDrivePlugin.ts';
import { bytesToBase64, isGzipBytes } from '../../utils/backupCompression.ts';
import { db } from '../../db/sqlite-simulation.ts';
import { dailyLocalSync } from '../../services/dailyLocalSyncService.ts';
import {
  auditDatabaseState,
  executeSafeRepairWithBackup,
  REPAIR_ARCHIVE_STORAGE_KEY,
  type DatabaseIntegrityAuditReport,
} from '../../services/databaseIntegrityRepair.ts';

interface Props {
  cardClass: string;
  subTextClass: string;
  isRestricted: boolean;
  onNotify: (message: string) => void;
  onRestored: () => void;
}

function formatArabicDateTime(iso: string | null | undefined): string {
  if (!iso) return 'لم تتم بعد';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('ar-YE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} كيلوبايت`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} ميجابايت`;
}

export const GoogleDriveBackupCard: React.FC<Props> = ({
  cardClass,
  subTextClass,
  isRestricted,
  onNotify,
  onRestored,
}) => {
  const [status, setStatus] = useState<DriveSyncStateSnapshot>({
    available: false,
    connected: false,
    email: null,
    storeKey: null,
    syncing: false,
    lastSyncAt: null,
    lastSyncDate: null,
    lastSyncedSeq: 0,
    pendingCount: 0,
    conflictCount: 0,
    initialSnapshotDone: false,
    lastError: null,
    lastErrorKind: null,
    needsInteractiveAuth: false,
    lastFileId: null,
    lastFolderId: null,
    lastFileName: null,
    lastUploadAt: null,
    lastRestoreAt: null,
    lastFileCount: 0,
    lastIntegrityResult: null,
    duplicateFolderCount: 0,
    lastBackupMode: null,
    totalUploadedBytes: 0,
    totalRawBytes: 0,
    totalSavedBytes: 0,
    lastCompressionRatio: 0,
    dedupSkippedCount: 0,
    incrementalChainLen: 0,
    retentionDailyCount: 30,
    retentionFullCount: 4,
    lastPrunedCount: 0,
    storageQuotaWarning: false,
  });
  const [busy, setBusy] = useState(false);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [files, setFiles] = useState<DriveBackupFileSummary[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<DriveConflictRecord[]>([]);
  const [showRestoreChooser, setShowRestoreChooser] = useState(false);
  const [restoreCatalog, setRestoreCatalog] = useState<DriveRestoreCatalogItem[]>([]);
  const [restoreCatalogError, setRestoreCatalogError] = useState<string | null>(null);
  const [restoreCandidate, setRestoreCandidate] = useState<DriveRestoreCandidate | null>(null);
  const [showFiles, setShowFiles] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [integrityReport, setIntegrityReport] = useState<DatabaseIntegrityAuditReport | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadExtras = async (connected: boolean, surfaceError = false) => {
    setConflicts(googleDriveBackup.listConflicts().filter((c) => c.status === 'pending'));
    if (connected) {
      try {
        const list = await googleDriveBackup.listDailyFiles();
        setFiles(list);
        setFilesError(null);
      } catch (err) {
        const mapped = toUserArabicDriveError(err, 'list');
        setFilesError(mapped.message);
        if (surfaceError) {
          onNotify(mapped.message);
        }
      }
    } else {
      setFiles([]);
      setFilesError(null);
    }
  };

  useEffect(() => {
    const unsubscribe = googleDriveBackup.subscribeStatus((next) => {
      setStatus(next);
      setConflicts(googleDriveBackup.listConflicts().filter((c) => c.status === 'pending'));
    });
    void googleDriveBackup.refreshStatus().then((next) => loadExtras(next.connected, false));
    return unsubscribe;
  }, []);

  const handleConnect = async (switchAccount = false) => {
    setBusy(true);
    try {
      const res = await googleDriveBackup.connect(switchAccount);
      await loadExtras(res.status.connected, false);
      if (res.initialUpload) {
        const note = res.initialUpload.completenessStatus === 'partial'
          ? ' (تم توثيق ملاحظة اكتمال جزئي للسجل التاريخي)'
          : '';
        onNotify(`تم ربط حساب Google Drive ورفع النسخة الاحتياطية الأولى بنجاح${note}.`);
      } else if (res.initialUploadError) {
        onNotify(`تم ربط الحساب، لكن فشل رفع النسخة التاريخية الأولى: ${res.initialUploadError} يمكنك إعادة المحاولة دون فصل الحساب.`);
      } else {
        onNotify('تم ربط حساب Google Drive بنجاح.');
      }
    } catch (err) {
      onNotify(toUserArabicDriveError(err, 'connect').message);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await googleDriveBackup.disconnect();
      setFiles([]);
      setFilesError(null);
      setRestoreCatalog([]);
      setRestoreCatalogError(null);
      setShowRestoreChooser(false);
      setRestoreCandidate(null);
      onNotify('تم فصل حساب Google Drive بأمان دون حذف أي نسخة سابقة.');
    } catch (err) {
      onNotify(toUserArabicDriveError(err, 'general').message);
    } finally {
      setBusy(false);
    }
  };

  const handleUploadNow = async (forceInitial = false) => {
    setBusy(true);
    try {
      const res = await googleDriveBackup.uploadNow({ forceInitial });
      await loadExtras(true, false);
      if (res.backupMode === 'dedup_skipped') {
        onNotify('لم تتغير بيانات متجرك منذ آخر رفع ناجح — تم تخطي التكرار لتوفير مساحة Google Drive.');
        return;
      }
      const modeLabel = res.backupMode === 'incremental' ? 'متدرجة مضغوطة' : 'كاملة مضغوطة';
      const savedNote = res.compressionRatioPercent && res.compressionRatioPercent > 0
        ? ` · وُفِّرت ${res.compressionRatioPercent}% من المساحة`
        : '';
      const partialNote = res.completenessStatus === 'partial'
        ? ' (ملاحظة: بعض البيانات التاريخية السحابية لم يُؤكَّد سحبها بعد)'
        : '';
      onNotify(`تم رفع النسخة الاحتياطية (${modeLabel}) بنجاح (${res.fileName})${savedNote}${partialNote}.`);
    } catch (err) {
      const mapped = toUserArabicDriveError(err, 'upload');
      if (mapped.kind === 'integrity_failed') {
        const storeId = db.getSharedPreferences().store_id ?? undefined;
        setIntegrityReport(auditDatabaseState(db.getRawState(), storeId));
      }
      onNotify(mapped.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRunIntegrityAudit = () => {
    const storeId = db.getSharedPreferences().store_id ?? undefined;
    const report = auditDatabaseState(db.getRawState(), storeId);
    setIntegrityReport(report);
    onNotify(report.summaryAr);
  };

  const handleExecuteSafeRepair = async () => {
    if (busy || isRestricted) return;
    setBusy(true);
    try {
      const storeId = db.getSharedPreferences().store_id ?? undefined;
      const result = await executeSafeRepairWithBackup({
        getState: () => db.getRawState(),
        expectedStoreId: storeId,
        applyAtomicState: (nextState) => db.replaceStateAtomic(nextState),
        rollbackAtomicState: (prevState) => db.replaceStateAtomic(prevState),
        savePreRepairBackup: async ({ key, json, sha256, createdAt }) => {
          try {
            await dailyLocalSync.savePreRestoreSafetySnapshot(JSON.parse(json).state);
          } catch {
            // Fall through to guaranteed localStorage copy below.
          }
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(key, JSON.stringify({ sha256, createdAt, json }));
          }
        },
        saveArchiveRecords: async (entries) => {
          if (typeof localStorage === 'undefined') return;
          try {
            const prev = JSON.parse(localStorage.getItem(REPAIR_ARCHIVE_STORAGE_KEY) || '[]');
            const next = [...(Array.isArray(prev) ? prev : []), ...entries].slice(-200);
            localStorage.setItem(REPAIR_ARCHIVE_STORAGE_KEY, JSON.stringify(next));
          } catch {
            // Archive write failure must never erase already verified data.
          }
        },
      });
      setIntegrityReport(auditDatabaseState(db.getRawState(), storeId));
      if (result.applied) {
        onRestored();
      }
      onNotify(result.messageAr);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تنفيذ الإصلاح الآمن للتكرارات.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenRestoreChooser = async () => {
    setShowRestoreChooser(true);
    setRestoreCandidate(null);
    setRestoreCatalogError(null);
    setLoadingCatalog(true);
    try {
      const catalog = await googleDriveBackup.listRestoreCatalog();
      setRestoreCatalog(catalog);
    } catch (err) {
      const mapped = toUserArabicDriveError(err, 'list');
      setRestoreCatalog([]);
      setRestoreCatalogError(mapped.message);
    } finally {
      setLoadingCatalog(false);
    }
  };

  const notifyPickedRestoreSuccess = async (res: {
    fileName: string;
    restoredDate: string;
    counts: {
      products: number;
      customers: number;
      sales: number;
      customer_payments: number;
      expenses: number;
    };
    restoredPreferencesCount: number;
  }) => {
    setRestoreCandidate(null);
    setShowRestoreChooser(false);
    setRestoreCatalogError(null);
    onRestored();
    await loadExtras(status.connected, false);
    const prefsSuffix =
      res.restoredPreferencesCount > 0 ? ` · ${res.restoredPreferencesCount} إعداد` : '';
    onNotify(
      `تم استعادة جميع بيانات متجرك بنجاح من (${res.fileName} - ${res.restoredDate}): ${res.counts.products} صنف · ${res.counts.customers} عميل · ${res.counts.sales} فاتورة · ${res.counts.customer_payments} دفعة · ${res.counts.expenses} مصروف${prefsSuffix}.`,
    );
  };

  const handleDirectDriveRestore = async () => {
    if (!status.available) {
      fileInputRef.current?.click();
      return;
    }
    setBusy(true);
    try {
      const res = await googleDriveBackup.pickAndRestoreFromDrive();
      await notifyPickedRestoreSuccess(res);
    } catch (err) {
      const mapped = toUserArabicDriveError(err, 'restore');
      onNotify(
        mapped.kind === 'cancelled'
          ? 'تم إلغاء اختيار الملف؛ بقيت بياناتك الحالية كما هي.'
          : mapped.message,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleFileInputChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const rawBuffer = new Uint8Array(await file.arrayBuffer());
      const compressed = isGzipBytes(rawBuffer);
      const res = await googleDriveBackup.restoreFromPickedFile({
        fileName: file.name,
        content: compressed ? '' : new TextDecoder('utf-8').decode(rawBuffer),
        base64: compressed ? bytesToBase64(rawBuffer) : undefined,
        sizeBytes: file.size,
      });
      await notifyPickedRestoreSuccess(res);
    } catch (err) {
      onNotify(toUserArabicDriveError(err, 'restore').message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreCandidate) return;
    setBusy(true);
    try {
      const res = await googleDriveBackup.restoreFromCandidate(restoreCandidate);
      setRestoreCandidate(null);
      setShowRestoreChooser(false);
      onRestored();
      await loadExtras(true, false);
      onNotify(
        `تم استعادة بيانات متجرك بنجاح من نسخة ${res.restoredDate} (${res.counts.products} صنف · ${res.counts.customers} عميل · ${res.counts.sales} فاتورة).`,
      );
    } catch (err) {
      const mapped = toUserArabicDriveError(err, 'restore');
      onNotify(mapped.message);
      // Keep the chooser open so the user can return and pick another backup safely.
      setRestoreCandidate(null);
      setRestoreCatalogError(mapped.message);
      setShowRestoreChooser(true);
    } finally {
      setBusy(false);
    }
  };

  const handleResolveConflict = async (conflictId: string, choice: 'local' | 'remote') => {
    setBusy(true);
    try {
      await googleDriveBackup.resolveConflict(conflictId, choice);
      await loadExtras(status.connected, false);
      onNotify(
        choice === 'local'
          ? 'تم الاحتفاظ بالنسخة المحلية لهذا السجل.'
          : 'تم اعتماد النسخة القادمة من الجهاز الآخر.',
      );
    } catch (err) {
      onNotify(toUserArabicDriveError(err, 'general').message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div dir="rtl" className="space-y-3 text-right">
      <div className={cardClass}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            {status.connected ? (
              <Cloud className="w-5 h-5 text-[#1E3A2F] shrink-0" />
            ) : (
              <CloudOff className="w-5 h-5 text-gray-400 shrink-0" />
            )}
            <div>
              <h3 className="font-bold text-sm">النسخ الاحتياطي السحابي (Google Drive)</h3>
              <p className={`text-[11px] ${subTextClass}`}>
                طبقة نسخ احتياطي مستقلة لا تؤثر على تسجيل الدخول أو قاعدة البيانات المحلية أو السحابية.
              </p>
            </div>
          </div>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
              status.connected
                ? status.initialSnapshotDone
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-900'
                : 'bg-gray-100 text-gray-600'
            }`}
          >
            {status.connected
              ? status.initialSnapshotDone
                ? 'متصل'
                : 'بانتظار أول نسخة'
              : 'غير متصل'}
          </span>
        </div>

        {!status.available && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-900">
            {WEB_UNAVAILABLE_MESSAGE}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="rounded-xl bg-black/5 p-2.5">
            <div className={subTextClass}>البريد الإلكتروني المرتبط</div>
            <div className="font-bold mt-0.5 break-all">{status.email || '—'}</div>
          </div>
          <div className="rounded-xl bg-black/5 p-2.5">
            <div className={subTextClass}>آخر مزامنة ناجحة</div>
            <div className="font-bold mt-0.5">{formatArabicDateTime(status.lastSyncAt)}</div>
          </div>
          <div className="rounded-xl bg-black/5 p-2.5">
            <div className={subTextClass}>العمليات المعلقة</div>
            <div className="font-bold mt-0.5">{status.pendingCount} عملية</div>
          </div>
          <div className="rounded-xl bg-black/5 p-2.5">
            <div className={subTextClass}>حالة المزامنة</div>
            <div className="font-bold mt-0.5">
              {status.syncing
                ? 'جارٍ الرفع والتحقق...'
                : status.needsInteractiveAuth
                  ? 'يتطلب إعادة ربط'
                  : status.connected && !status.initialSnapshotDone
                    ? 'لم تكتمل النسخة الأولى'
                    : status.connected
                      ? 'جاهز'
                      : 'بانتظار الربط'}
            </div>
          </div>
        </div>

        {status.connected && !status.initialSnapshotDone && !status.syncing && (
          <div className="rounded-xl bg-amber-50 border border-amber-300 p-2.5 text-[11px] text-amber-950 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <span>
                لم يكتمل رفع النسخة التاريخية الأولى بعد. بياناتك المحلية محفوظة بالكامل، ويمكنك إعادة المحاولة دون فصل الحساب.
              </span>
            </div>
            <button
              type="button"
              disabled={busy || !status.available}
              onClick={() => void handleUploadNow(true)}
              className="w-full rounded-lg bg-amber-700 text-white py-2 text-[11px] font-bold flex items-center justify-center gap-1.5 disabled:opacity-45"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة محاولة رفع النسخة التاريخية الأولى</span>
            </button>
          </div>
        )}

        {status.lastError && (
          <div className="rounded-xl bg-red-50 border border-red-200 p-2.5 text-[11px] text-red-800 space-y-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{status.lastError}</span>
            </div>
            {status.connected && (
              <div className="flex gap-2">
                {status.needsInteractiveAuth || status.lastErrorKind === 'auth_expired' ? (
                  <button
                    type="button"
                    disabled={busy || !status.available}
                    onClick={() => void handleConnect(false)}
                    className="rounded-lg bg-red-700 text-white px-3 py-1.5 text-[11px] font-bold"
                  >
                    إعادة ربط الحساب
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || status.syncing || !status.available}
                    onClick={() => void handleUploadNow(!status.initialSnapshotDone)}
                    className="rounded-lg bg-red-700 text-white px-3 py-1.5 text-[11px] font-bold"
                  >
                    إعادة المحاولة الآن
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.gz,application/json,application/gzip,application/x-gzip"
          className="hidden"
          onChange={(e) => void handleFileInputChange(e)}
        />

        <div className="rounded-xl border border-emerald-700/20 dark:border-emerald-500/25 bg-emerald-50/70 dark:bg-emerald-950/35 px-3 py-2 text-[11px] leading-relaxed text-emerald-950 dark:text-emerald-100">
          سياسة الحماية v1.5.0: لا تُحذف النسخ اليومية أو الأسبوعية تلقائياً بعد الرفع، وتُعزل بيانات كل متجر في مجلده الخاص.
        </div>

        <div className="grid grid-cols-1 gap-2">
          <button
            type="button"
            disabled={busy || isRestricted}
            onClick={() => void handleDirectDriveRestore()}
            className="w-full rounded-xl border-2 border-[#1E3A2F] bg-[#1E3A2F]/5 text-[#1E3A2F] py-3 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45"
          >
            {busy ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>استعادة آخر نسخة وعملياتها</span>
          </button>

          {!status.connected ? (
            <button
              type="button"
              disabled={busy || !status.available}
              onClick={() => void handleConnect(false)}
              className="w-full rounded-xl bg-[#1E3A2F] text-white py-3 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45"
            >
              <Cloud className="w-4 h-4" />
              <span>ربط Google Drive</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={busy || status.syncing || !status.available}
                onClick={() => void handleUploadNow(!status.initialSnapshotDone)}
                className="w-full rounded-xl bg-[#1E3A2F] text-white py-3 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45"
              >
                {busy || status.syncing ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Upload className="w-4 h-4" />
                )}
                <span>رفع بياناتي إلى Google Drive الآن</span>
              </button>

              <button
                type="button"
                disabled={busy || loadingCatalog || isRestricted || !status.available}
                onClick={() => void handleOpenRestoreChooser()}
                className="w-full rounded-xl border border-[#1E3A2F]/30 py-2.5 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45"
              >
                <FolderOpen className="w-4 h-4" />
                <span>تصفح النسخ عبر الحساب المرتبط</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy || !status.available}
                  onClick={() => {
                    const next = !showFiles;
                    setShowFiles(next);
                    if (next) void loadExtras(true, true);
                  }}
                  className="rounded-xl border border-black/15 py-2 text-[11px] font-bold flex items-center justify-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>عرض النسخ اليومية</span>
                </button>
                <button
                  type="button"
                  disabled={busy || !status.available}
                  onClick={() => void handleConnect(true)}
                  className="rounded-xl border border-black/15 py-2 text-[11px] font-bold flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>تبديل الحساب</span>
                </button>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const next = !showDiagnostics;
                  setShowDiagnostics(next);
                  if (next) handleRunIntegrityAudit();
                }}
                className="w-full rounded-xl border border-black/10 py-1.5 text-[10px] font-semibold flex items-center justify-center gap-1.5 opacity-80"
              >
                <Info className="w-3.5 h-3.5" />
                <span>{showDiagnostics ? 'إخفاء تفاصيل النسخ' : 'عرض تفاصيل النسخ والتشخيص'}</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDisconnect()}
                className="w-full rounded-xl border border-red-200 bg-red-50 text-red-700 py-2 text-[11px] font-bold flex items-center justify-center gap-1.5"
              >
                <Unlink className="w-3.5 h-3.5" />
                <span>فصل الحساب</span>
              </button>
            </>
          )}
        </div>

        {(status.lastErrorKind === 'integrity_failed' || (integrityReport && !integrityReport.valid)) && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-[11px] text-amber-950 space-y-2">
            <div className="flex items-start gap-2 font-bold">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <span>فحص سلامة المعرّفات والتكرارات</span>
            </div>
            <p className="leading-relaxed">
              {integrityReport?.summaryAr || 'تم إيقاف الرفع لحماية بياناتك بسبب رصد معرّفات مكررة أو خلل هيكلي. يمكنك فحص التفاصيل وإصلاح التكرارات المتطابقة بأمان مع حفظ نسخة احتياطية محلية أولاً.'}
            </p>
            {integrityReport && integrityReport.safeRepairableGroups.length > 0 && (
              <div className="text-[10px] bg-white/70 rounded-lg p-2 space-y-1">
                {integrityReport.safeRepairableGroups.slice(0, 6).map((g) => (
                  <div key={`${String(g.collection)}:${g.key}`}>
                    • الجدول <strong>{String(g.collection)}</strong> — معرّف مكرر <strong>({g.key})</strong> ({g.count} نسخ)
                  </div>
                ))}
              </div>
            )}
            {integrityReport && integrityReport.unresolvedConflicts.length > 0 && (
              <div className="text-[10px] bg-red-50 border border-red-200 text-red-900 rounded-lg p-2 space-y-1">
                <div className="font-bold">تعارضات تحتاج مراجعة يدوية (لن تُحذف تلقائياً):</div>
                {integrityReport.unresolvedConflicts.slice(0, 4).map((g) => (
                  <div key={`conflict:${String(g.collection)}:${g.key}`}>
                    • <strong>{String(g.collection)}</strong> — ({g.key}) ({g.count} سجلات مختلفة)
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleRunIntegrityAudit}
                className="flex-1 rounded-lg border border-amber-400 bg-white dark:bg-[#0D1613] text-amber-900 dark:text-amber-200 px-2.5 py-2 text-[11px] font-bold"
              >
                فحص قاعدة البيانات
              </button>
              {integrityReport && integrityReport.safeRepairableGroups.length > 0 && !isRestricted && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleExecuteSafeRepair()}
                  className="flex-1 rounded-lg bg-[#1E3A2F] text-white px-2.5 py-2 text-[11px] font-bold disabled:opacity-45"
                >
                  إصلاح آمن مع نسخة احتياطية
                </button>
              )}
            </div>
          </div>
        )}

        {status.storageQuotaWarning && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
            <span>مساحة Google Drive ممتلئة تقريباً. بياناتك المحلية محفوظة بالكامل ولن يُحذف أي سجل. فرّغ مساحة أو راجع سياسة الاحتفاظ.</span>
          </div>
        )}

        {status.connected && (
          <div className="rounded-xl bg-[#1E3A2F]/5 border border-[#1E3A2F]/15 p-2.5 text-[10px] space-y-1">
            <div className="font-bold text-[11px] text-[#1E3A2F]">ملخص المساحة والتوفير الذكي</div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              <div>حجم النسخ المرفوعة: <strong>{formatFileSize(status.totalUploadedBytes)}</strong></div>
              <div>المساحة الموفّرة: <strong className="text-emerald-700">{formatFileSize(status.totalSavedBytes)}</strong></div>
              <div>نسبة التوفير (آخر رفع): <strong>{status.lastCompressionRatio}%</strong></div>
              <div>عمليات التكرار المتخطاة: <strong>{status.dedupSkippedCount}</strong></div>
              <div>نوع آخر نسخة: <strong>{status.lastBackupMode === 'incremental' ? 'متدرجة' : status.lastBackupMode === 'dedup_skipped' ? 'بلا تغيير' : status.lastBackupMode === 'full' ? 'كاملة' : '—'}</strong></div>
              <div>سياسة الاحتفاظ: <strong>{status.retentionDailyCount} يوم / {status.retentionFullCount} كاملة</strong></div>
            </div>
          </div>
        )}

        {showDiagnostics && (
          <div className="rounded-xl bg-black/5 p-2.5 text-[10px] space-y-1">
            <div>آخر ملف مرفوع: <strong>{status.lastFileName || '—'}</strong></div>
            <div>معرّف آخر ملف: <strong className="break-all">{status.lastFileId || '—'}</strong></div>
            <div>معرّف المجلد: <strong className="break-all">{status.lastFolderId || '—'}</strong></div>
            <div>وقت آخر رفع ناجح: <strong>{formatArabicDateTime(status.lastUploadAt)}</strong></div>
            <div>وقت آخر استعادة ناجحة: <strong>{formatArabicDateTime(status.lastRestoreAt)}</strong></div>
            <div>عدد النسخ المكتشفة: <strong>{status.lastFileCount}</strong></div>
            <div>العمليات المعلقة: <strong>{status.pendingCount}</strong></div>
            <div>حالة سلامة آخر نسخة: <strong>{status.lastIntegrityResult === 'verified' ? 'سليمة ومحققة' : 'لم يُتحقق بعد'}</strong></div>
            {status.duplicateFolderCount > 0 && (
              <div className="text-amber-800">تم اكتشاف مجلدات مكررة ({status.duplicateFolderCount}) وتم فحصها جميعاً بأمان.</div>
            )}
          </div>
        )}
      </div>

      {/* Manual backup chooser screen (NEVER auto-restores the newest file!) */}
      {showRestoreChooser && !restoreCandidate && (
        <div className={`${cardClass} border-2 border-[#1E3A2F]`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              <FolderOpen className="w-5 h-5 text-[#1E3A2F]" />
              <span>اختر النسخة الاحتياطية للاستعادة</span>
            </div>
            <button
              type="button"
              onClick={() => setShowRestoreChooser(false)}
              className="p-1 rounded-lg hover:bg-black/5"
              aria-label="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className={`text-[11px] ${subTextClass}`}>
            تُعرض جميع النسخ الاحتياطية الموجودة فعلياً في Google Drive من الأحدث إلى الأقدم. اختر النسخة المطلوبة بنفسك لمراجعة ملخصها قبل الاستعادة.
          </p>

          {loadingCatalog ? (
            <div className="py-6 flex flex-col items-center justify-center gap-2 text-xs">
              <RefreshCw className="w-5 h-5 animate-spin text-[#1E3A2F]" />
              <span>جارٍ جلب جميع النسخ الاحتياطية والتحقق من سلامتها...</span>
            </div>
          ) : restoreCatalogError ? (
            <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-[11px] text-red-800 space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{restoreCatalogError}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleOpenRestoreChooser()}
                className="rounded-lg bg-red-700 text-white px-3 py-1.5 font-bold"
              >
                إعادة المحاولة
              </button>
            </div>
          ) : restoreCatalog.length === 0 ? (
            <div className="rounded-xl bg-black/5 p-3 text-[11px]">
              لم يتم العثور على نسخ احتياطية لهذا المتجر.
            </div>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {restoreCatalog.map((item) => {
                const isValid = item.status === 'valid' && Boolean(item.candidate);
                const badgeClass =
                  item.status === 'valid'
                    ? item.completenessStatus === 'partial'
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-emerald-100 text-emerald-800'
                    : item.status === 'store_mismatch'
                      ? 'bg-purple-100 text-purple-900'
                      : 'bg-red-100 text-red-800';
                return (
                  <div
                    key={item.file.fileId}
                    className="rounded-xl border border-black/15 p-3 space-y-1.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-bold text-xs">{item.file.name}</div>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeClass}`}>
                        {item.statusLabelAr}
                      </span>
                    </div>
                    <div className={`grid grid-cols-2 gap-1 ${subTextClass}`}>
                      <div>تاريخ النسخة: <strong className="text-current">{item.file.dateKey}</strong></div>
                      <div>الحجم: <strong className="text-current">{formatFileSize(item.file.sizeBytes)}</strong></div>
                      <div>بداية البيانات: <strong className="text-current">{item.dataStartDate || 'غير محدد'}</strong></div>
                      <div>هوية المتجر: <strong className="text-current">{item.storeId ? `متجر #${item.storeId}` : item.storeKey || 'غير محدد'}</strong></div>
                    </div>
                    <div className={subTextClass}>
                      آخر تحديث: <strong className="text-current">{formatArabicDateTime(item.updatedAt)}</strong>
                      {item.isInitialHistoricalSnapshot ? ' · نسخة تاريخية أولى' : ''}
                    </div>
                    {item.completenessWarnings.length > 0 && (
                      <div className="rounded-lg bg-amber-50 text-amber-900 p-1.5 text-[10px]">
                        {item.completenessWarnings[0]}
                      </div>
                    )}
                    {item.errorAr && (
                      <div className="rounded-lg bg-red-50 text-red-800 p-1.5 text-[10px]">
                        {item.errorAr}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={!isValid || busy || isRestricted}
                      onClick={() => {
                        if (item.candidate) {
                          setRestoreCandidate(item.candidate);
                        }
                      }}
                      className="w-full rounded-lg bg-[#1E3A2F] text-white py-2 text-[11px] font-bold disabled:bg-gray-300 disabled:text-gray-600"
                    >
                      {isValid ? 'مراجعة هذه النسخة للاستعادة' : 'غير قابلة للاستعادة'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Confirmation step with full summary of the selected backup */}
      {restoreCandidate && (
        <div className={`${cardClass} border-2 border-[#C9A961]`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              <ShieldCheck className="w-5 h-5 text-[#1E3A2F]" />
              <span>تأكيد استعادة النسخة المختارة</span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setRestoreCandidate(null);
                setShowRestoreChooser(true);
              }}
              className="text-[11px] font-bold text-[#1E3A2F] flex items-center gap-1"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              <span>رجوع</span>
            </button>
          </div>
          <div className="text-[11px] space-y-1.5">
            <div>اسم الملف: <strong>{restoreCandidate.file.name}</strong></div>
            <div>تاريخ النسخة: <strong>{restoreCandidate.file.dateKey}</strong></div>
            <div>تاريخ بداية البيانات: <strong>{restoreCandidate.dataStartDate || 'غير محدد'}</strong></div>
            <div>هوية المتجر: <strong>{restoreCandidate.report.metadata.store_id ? `متجر #${restoreCandidate.report.metadata.store_id}` : restoreCandidate.file.storeKey || '—'}</strong></div>
            <div>آخر تحديث: <strong>{formatArabicDateTime(restoreCandidate.updatedAt)}</strong></div>
            <div>تتضمن إعدادات المتجر: <strong>{restoreCandidate.hasStorePreferences ? 'نعم' : 'لا (نسخة أقدم)'}</strong></div>
            {restoreCandidate.report.counts && (
              <div className="rounded-xl bg-black/5 p-2 grid grid-cols-2 gap-1">
                <div>الأصناف: <strong>{restoreCandidate.report.counts.products}</strong></div>
                <div>العملاء: <strong>{restoreCandidate.report.counts.customers}</strong></div>
                <div>المبيعات: <strong>{restoreCandidate.report.counts.sales}</strong></div>
                <div>المرتجعات: <strong>{restoreCandidate.report.counts.returns}</strong></div>
                <div>المدفوعات: <strong>{restoreCandidate.report.counts.customer_payments}</strong></div>
                <div>المصروفات: <strong>{restoreCandidate.report.counts.expenses}</strong></div>
                <div>كشوف الحسابات: <strong>{restoreCandidate.report.counts.customer_ledger}</strong></div>
                <div>الورديات: <strong>{restoreCandidate.report.counts.drawer_shifts}</strong></div>
              </div>
            )}
            {restoreCandidate.completenessWarnings.length > 0 && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-amber-900">
                {restoreCandidate.completenessWarnings.join(' — ')}
              </div>
            )}
            <p className={subTextClass}>
              سيتم إنشاء نسخة أمان محلية من بياناتك الحالية قبل الاستعادة والتحقق من سلامة الأرصدة والعلاقات بعد التطبيق.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmRestore()}
              className="rounded-xl bg-[#1E3A2F] text-white py-2.5 text-xs font-bold flex items-center justify-center gap-1.5"
            >
              {busy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
              <span>تأكيد الاستعادة الآن</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setRestoreCandidate(null);
                setShowRestoreChooser(true);
              }}
              className="rounded-xl border border-black/20 py-2.5 text-xs font-bold"
            >
              إلغاء والعودة
            </button>
          </div>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className={`${cardClass} border border-amber-300 dark:border-amber-500/50 bg-amber-50/70 dark:bg-amber-950/35`}>
          <div className="flex items-center gap-2 text-xs font-bold text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4" />
            <span>تعارضات تحتاج إلى معالجة يدوية ({conflicts.length})</span>
          </div>
          <div className="space-y-2">
            {conflicts.map((conflict) => (
              <div key={conflict.conflict_id} className="rounded-xl bg-white dark:bg-[#121D19] p-2.5 border border-amber-200 dark:border-amber-700/50 text-[11px] text-gray-900 dark:text-gray-100 space-y-1.5">
                <div className="font-bold">
                  {conflict.entity} · {conflict.record_id}
                </div>
                <div className={subTextClass}>
                  الحقول المختلفة: {conflict.differing_fields.join('، ')}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolveConflict(conflict.conflict_id, 'local')}
                    className="rounded-lg bg-[#1E3A2F] text-white py-1.5 font-bold"
                  >
                    الاحتفاظ بالمحلي
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResolveConflict(conflict.conflict_id, 'remote')}
                    className="rounded-lg border border-[#1E3A2F]/40 py-1.5 font-bold"
                  >
                    اعتماد الجهاز الآخر
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {showFiles && (
        <div className={cardClass}>
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-xs">النسخ اليومية في Google Drive ({files.length})</h4>
            <CheckCircle2 className="w-4 h-4 text-[#1E3A2F]" />
          </div>
          {filesError ? (
            <div className="rounded-xl bg-red-50 border border-red-200 p-2.5 text-[11px] text-red-800 space-y-2">
              <div>{filesError}</div>
              <button
                type="button"
                onClick={() => void loadExtras(true, true)}
                className="rounded-lg bg-red-700 text-white px-3 py-1 font-bold"
              >
                إعادة المحاولة
              </button>
            </div>
          ) : files.length === 0 ? (
            <p className={`text-[11px] ${subTextClass}`}>لم يتم العثور على نسخ احتياطية لهذا المتجر بعد.</p>
          ) : (
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {files.map((file) => (
                <div
                  key={file.fileId}
                  className="rounded-xl border border-black/10 p-2 flex items-center justify-between gap-2 text-[11px]"
                >
                  <div>
                    <div className="font-bold">{file.name}</div>
                    <div className={subTextClass}>
                      {formatFileSize(file.sizeBytes)}
                      {file.dataStartDate ? ` · بداية البيانات: ${file.dataStartDate}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy || isRestricted}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const candidate = await googleDriveBackup.inspectBackupFile(file);
                        setRestoreCandidate(candidate);
                      } catch (err) {
                        onNotify(toUserArabicDriveError(err, 'restore').message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded-lg border border-[#1E3A2F]/30 px-2.5 py-1 font-bold shrink-0"
                  >
                    مراجعة
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
