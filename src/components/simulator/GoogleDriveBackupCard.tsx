import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import { googleDriveBackup } from '../../services/googleDriveBackupInstance.ts';
import type {
  DriveRestoreCandidate,
  DriveSyncStateSnapshot,
} from '../../services/googleDriveBackupService.ts';
import type {
  DriveBackupFileSummary,
  DriveConflictRecord,
} from '../../types/index.ts';
import { WEB_UNAVAILABLE_MESSAGE } from '../../services/googleDrivePlugin.ts';

interface Props {
  cardClass: string;
  subTextClass: string;
  isRestricted: boolean;
  onNotify: (message: string) => void;
  onRestored: () => void;
}

function formatArabicDateTime(iso: string | null): string {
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
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
    needsInteractiveAuth: false,
  });
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<DriveBackupFileSummary[]>([]);
  const [conflicts, setConflicts] = useState<DriveConflictRecord[]>([]);
  const [restoreCandidate, setRestoreCandidate] = useState<DriveRestoreCandidate | null>(null);
  const [showFiles, setShowFiles] = useState(false);

  const loadExtras = async (connected: boolean) => {
    setConflicts(googleDriveBackup.listConflicts().filter((c) => c.status === 'pending'));
    if (connected) {
      try {
        const list = await googleDriveBackup.listDailyFiles();
        setFiles(list);
      } catch {
        // Keep previous list if offline.
      }
    } else {
      setFiles([]);
    }
  };

  useEffect(() => {
    const unsubscribe = googleDriveBackup.subscribeStatus((next) => {
      setStatus(next);
      setConflicts(googleDriveBackup.listConflicts().filter((c) => c.status === 'pending'));
    });
    void googleDriveBackup.refreshStatus().then((next) => loadExtras(next.connected));
    return unsubscribe;
  }, []);

  const handleConnect = async (switchAccount = false) => {
    setBusy(true);
    try {
      const res = await googleDriveBackup.connect(switchAccount);
      await loadExtras(res.status.connected);
      if (res.initialUpload) {
        onNotify(`تم ربط Google Drive (${res.status.email}) ورفع النسخة التاريخية الأولى بنجاح.`);
      } else if (res.initialUploadError) {
        onNotify(`تم ربط الحساب (${res.status.email})، لكن تعذر رفع النسخة الأولى الآن: ${res.initialUploadError}`);
      } else {
        onNotify(`تم ربط حساب Google Drive بنجاح (${res.status.email}).`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر ربط حساب Google Drive.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      await googleDriveBackup.disconnect();
      setFiles([]);
      setRestoreCandidate(null);
      onNotify('تم فصل حساب Google Drive بأمان دون حذف أي نسخة سابقة.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر فصل الحساب.');
    } finally {
      setBusy(false);
    }
  };

  const handleUploadNow = async () => {
    setBusy(true);
    try {
      const res = await googleDriveBackup.uploadNow();
      await loadExtras(true);
      onNotify(`تم رفع النسخة (${res.fileName}) والتحقق منها بنجاح (${res.operationsUploaded} عملية).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر رفع النسخة إلى Google Drive.');
    } finally {
      setBusy(false);
    }
  };

  const handlePrepareRestore = async () => {
    setBusy(true);
    try {
      const candidate = await googleDriveBackup.findLatestValidBackup();
      setRestoreCandidate(candidate);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر العثور على نسخة صالحة للاستعادة.');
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
      onRestored();
      await loadExtras(true);
      const fallbackNote = res.isFallback
        ? ' (تم استخدام أحدث نسخة سابقة سليمة بعد تخطي ملف تالف)'
        : '';
      onNotify(
        `تمت استعادة البيانات من ${res.restoredDate}${fallbackNote} (${res.counts.products} صنف · ${res.counts.sales} فاتورة).`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذرت الاستعادة؛ بقيت بياناتك الحالية آمنة.');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveConflict = async (conflictId: string, choice: 'local' | 'remote') => {
    setBusy(true);
    try {
      await googleDriveBackup.resolveConflict(conflictId, choice);
      await loadExtras(status.connected);
      onNotify(choice === 'local' ? 'تم الاحتفاظ بالنسخة المحلية لهذا السجل.' : 'تم اعتماد النسخة القادمة من الجهاز الآخر.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذرت معالجة التعارض.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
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
                طبقة نسخ احتياطي مستقلة لا تؤثر على تسجيل الدخول أو SQLite أو Supabase.
              </p>
            </div>
          </div>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
              status.connected
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-gray-100 text-gray-600'
            }`}
          >
            {status.connected ? 'متصل' : 'غير متصل'}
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
                ? 'جاري الرفع والتحقق...'
                : status.needsInteractiveAuth
                  ? 'يتطلب إعادة تفويض'
                  : status.connected
                    ? 'جاهز'
                    : 'بانتظار الربط'}
            </div>
          </div>
        </div>

        {status.lastError && (
          <div className="rounded-xl bg-red-50 border border-red-200 p-2.5 text-[11px] text-red-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{status.lastError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 gap-2">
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
                onClick={() => void handleUploadNow()}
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
                disabled={busy || isRestricted || !status.available}
                onClick={() => void handlePrepareRestore()}
                className="w-full rounded-xl border border-[#1E3A2F]/30 py-2.5 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45"
              >
                <Download className="w-4 h-4" />
                <span>استعادة بياناتي</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy || !status.available}
                  onClick={() => {
                    setShowFiles((v) => !v);
                    if (!showFiles) void loadExtras(true);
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
                onClick={() => void handleDisconnect()}
                className="w-full rounded-xl border border-red-200 bg-red-50 text-red-700 py-2 text-[11px] font-bold flex items-center justify-center gap-1.5"
              >
                <Unlink className="w-3.5 h-3.5" />
                <span>فصل الحساب</span>
              </button>
            </>
          )}
        </div>
      </div>

      {restoreCandidate && (
        <div className={`${cardClass} border-2 border-[#C9A961]`}>
          <div className="flex items-center gap-2 text-sm font-bold">
            <ShieldCheck className="w-5 h-5 text-[#1E3A2F]" />
            <span>تأكيد استعادة النسخة الاحتياطية</span>
          </div>
          <div className="text-[11px] space-y-1">
            <div>الملف: <strong>{restoreCandidate.file.name}</strong></div>
            <div>آخر تحديث: <strong>{formatArabicDateTime(restoreCandidate.updatedAt)}</strong></div>
            <div>آخر عملية محفوظة (Seq): <strong>{restoreCandidate.lastDeviceSeq}</strong></div>
            <div>عدد العمليات اليومية: <strong>{restoreCandidate.operationsCount}</strong></div>
            {restoreCandidate.isFallback && (
              <div className="text-amber-800 bg-amber-50 rounded-lg p-2">
                تم تخطي ملف أحدث تالف والاختيار التلقائي لأحدث نسخة سابقة سليمة ({restoreCandidate.file.dateKey}).
              </div>
            )}
            <p className={subTextClass}>
              سيتم إنشاء نسخة أمان محلية من بياناتك الحالية قبل الاستعادة والتحقق من الأرصدة والسجلات بعد التطبيق.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmRestore()}
              className="rounded-xl bg-[#1E3A2F] text-white py-2.5 text-xs font-bold"
            >
              استعادة الآن
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setRestoreCandidate(null)}
              className="rounded-xl border border-black/20 py-2.5 text-xs font-bold"
            >
              إلغاء
            </button>
          </div>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className={`${cardClass} border border-amber-300 bg-amber-50/70`}>
          <div className="flex items-center gap-2 text-xs font-bold text-amber-900">
            <AlertTriangle className="w-4 h-4" />
            <span>تعارضات تحتاج إلى معالجة يدوية ({conflicts.length})</span>
          </div>
          <div className="space-y-2">
            {conflicts.map((conflict) => (
              <div key={conflict.conflict_id} className="rounded-xl bg-white p-2.5 border border-amber-200 text-[11px] space-y-1.5">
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
          {files.length === 0 ? (
            <p className={`text-[11px] ${subTextClass}`}>لا توجد نسخ يومية محفوظة بعد داخل مجلد المتجر.</p>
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
                      {file.lastDeviceSeq !== undefined ? ` · Seq ${file.lastDeviceSeq}` : ''}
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
                        onNotify(err instanceof Error ? err.message : 'تعذر فحص الملف.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded-lg border border-[#1E3A2F]/30 px-2.5 py-1 font-bold shrink-0"
                  >
                    استعادة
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
