/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';
import {
  DEFAULT_OFFICIAL_DOWNLOAD_URL,
  isAllowedOfficialDownloadUrl,
  type AppUpdateConfig,
} from '../../services/appUpdateService.ts';
import {
  createAndSaveRescueBackup,
  shareVerifiedRescueBackup,
  translateRescueBackupError,
  type RescueBackupOutcome,
} from '../../services/rescueBackupService.ts';

interface ForceUpdateScreenProps {
  config: AppUpdateConfig;
  installedVersionCode: number;
  storeId?: number | null;
  onRetry: () => Promise<boolean>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 بايت';
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} كيلوبايت`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} ميجابايت`;
}

export const ForceUpdateScreen: React.FC<ForceUpdateScreenProps> = ({
  config,
  installedVersionCode,
  storeId,
  onRetry,
}) => {
  const { isDarkMode } = useTheme();
  const [retrying, setRetrying] = useState(false);
  const [retryNotice, setRetryNotice] = useState('');
  const [backupBusy, setBackupBusy] = useState<'save' | 'share' | null>(null);
  const [backupOutcome, setBackupOutcome] = useState<RescueBackupOutcome | null>(null);
  const [backupError, setBackupError] = useState('');

  const safeDownloadUrl = isAllowedOfficialDownloadUrl(config.downloadUrl)
    ? config.downloadUrl
    : DEFAULT_OFFICIAL_DOWNLOAD_URL;

  const handleRetryClick = async () => {
    if (retrying) return;
    setRetrying(true);
    setRetryNotice('');
    try {
      const stillBlocked = await onRetry();
      if (stillBlocked) {
        setRetryNotice('لا يزال التحديث مطلوباً للاستمرار. يرجى حفظ نسخة احتياطية ثم تنزيل وتثبيت الإصدار الجديد.');
      }
    } catch {
      setRetryNotice('تعذر التحقق الآن. تأكد من اتصالك بالإنترنت ثم حاول مرة أخرى.');
    } finally {
      setRetrying(false);
    }
  };

  const handleSaveRescueBackup = async () => {
    if (backupBusy) return;
    setBackupBusy('save');
    setBackupError('');
    try {
      const outcome = await createAndSaveRescueBackup({ storeId });
      if (outcome.cancelled) {
        setBackupOutcome(null);
        setBackupError(outcome.message);
      } else if (outcome.ok && outcome.verified) {
        setBackupOutcome(outcome);
        setBackupError('');
      } else {
        setBackupOutcome(null);
        setBackupError('تعذر إنشاء النسخة الاحتياطية بالكامل. لم يتم تأكيد حفظ بياناتك. حاول مرة أخرى.');
      }
    } catch (err) {
      setBackupOutcome(null);
      setBackupError(translateRescueBackupError(err));
    } finally {
      setBackupBusy(null);
    }
  };

  const handleShareRescueBackup = async () => {
    if (backupBusy) return;
    setBackupBusy('share');
    setBackupError('');
    try {
      const outcome = await shareVerifiedRescueBackup({ storeId });
      if (outcome.ok && outcome.verified) {
        setBackupOutcome(outcome);
      } else {
        setBackupError('تعذر إنشاء النسخة الاحتياطية بالكامل. لم يتم تأكيد حفظ بياناتك. حاول مرة أخرى.');
      }
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setBackupError(translateRescueBackupError(err));
      }
    } finally {
      setBackupBusy(null);
    }
  };

  return (
    <div
      dir="rtl"
      className={`min-h-[100dvh] w-full flex items-center justify-center p-3 overflow-y-auto ${
        isDarkMode
          ? 'bg-[#0A110E] text-gray-100'
          : 'bg-[#FAF8F3] text-gray-900'
      }`}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="force-update-title"
    >
      <div
        className={`w-full max-w-md max-h-[96dvh] flex flex-col rounded-3xl border shadow-2xl overflow-hidden ${
          isDarkMode
            ? 'bg-[#121B17] border-emerald-900/80'
            : 'bg-white border-emerald-900/15'
        }`}
      >
        {/* Top brand bar */}
        <div className="bg-[#0B3D2E] text-white px-5 py-4 text-center border-b-2 border-[#C9A961] space-y-1 shrink-0">
          <div className="mx-auto w-11 h-11 rounded-2xl bg-[#14523E] border border-[#C9A961]/70 flex items-center justify-center shadow-inner">
            <ShieldAlert className="w-6 h-6 text-[#C9A961]" />
          </div>
          <p className="text-[11px] font-bold text-[#C9A961] tracking-wide">
            بقالتي برو محاسبك الأمين
          </p>
          <h1 id="force-update-title" className="text-lg font-extrabold">
            احفظ بيانات متجرك قبل التحديث
          </h1>
        </div>

        {/* Scrollable body — rescue backup button is always first and immediately visible */}
        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {/* Primary Rescue Backup Block (Offline, External Storage via Android SAF) */}
          <div
            className={`rounded-2xl border-2 p-3 space-y-2.5 ${
              backupOutcome?.verified
                ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/40'
                : 'border-[#C9A961] bg-amber-50/60 dark:bg-amber-950/25'
            }`}
          >
            <div className="flex items-start gap-2 text-xs leading-relaxed">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <div className="space-y-0.5">
                <p className="font-extrabold text-gray-900 dark:text-gray-100">
                  الخطوة 1 (ضرورية لحماية بياناتك)
                </p>
                <p className="text-[11px] text-gray-700 dark:text-gray-200">
                  إذا اختلف توقيع النسخة القديمة عن الحديثة فقد يطلب Android إزالة التطبيق القديم مما يحذف البيانات المحلية. احفظ نسخة احتياطية خارج التطبيق أولاً (لا يحتاج إنترنت).
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={backupBusy !== null}
              onClick={() => void handleSaveRescueBackup()}
              data-testid="force_update_rescue_backup_button"
              className="w-full min-h-[48px] rounded-xl bg-[#C9A961] hover:bg-[#d6b76f] text-[#0B3D2E] px-3 py-2.5 text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 shadow-sm transition active:scale-[0.99] disabled:opacity-60"
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>
                {backupBusy === 'save'
                  ? 'جارٍ إنشاء النسخة والتحقق منها…'
                  : 'حفظ نسخة احتياطية من بيانات متجري'}
              </span>
            </button>

            <button
              type="button"
              disabled={backupBusy !== null}
              onClick={() => void handleShareRescueBackup()}
              data-testid="force_update_share_backup_button"
              className={`w-full min-h-[42px] rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-50 ${
                isDarkMode
                  ? 'border-emerald-700/80 bg-[#0F241D] text-emerald-100 hover:bg-emerald-950/60'
                  : 'border-emerald-800/30 bg-white text-[#0B3D2E] hover:bg-emerald-50'
              }`}
            >
              <Send className="w-3.5 h-3.5 shrink-0" />
              <span>
                {backupBusy === 'share'
                  ? 'جارٍ تجهيز الملف للمشاركة…'
                  : 'مشاركة النسخة الاحتياطية (واتساب / Drive / ملفات)'}
              </span>
            </button>

            {backupError && (
              <div
                role="alert"
                className="rounded-xl border border-red-400/70 bg-red-50 dark:bg-red-950/50 px-3 py-2 text-[11px] font-bold text-red-800 dark:text-red-200 leading-relaxed"
              >
                {backupError}
              </div>
            )}

            {backupOutcome?.verified && (
              <div
                role="status"
                data-testid="force_update_backup_verified"
                className="rounded-xl border border-emerald-500/70 bg-white/80 dark:bg-[#0D1E18] px-3 py-2 text-[11px] space-y-1 text-emerald-950 dark:text-emerald-100"
              >
                <div className="flex items-center gap-1.5 font-extrabold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{backupOutcome.message}</span>
                </div>
                <p className="font-mono text-[10px] break-all" dir="ltr">
                  {backupOutcome.fileName}
                </p>
                <p>
                  المكان: <strong>{backupOutcome.locationLabel}</strong> • الحجم:{' '}
                  <strong>{formatBytes(backupOutcome.sizeBytes)}</strong>
                </p>
                <p>
                  البيانات المحفوظة: <strong>{backupOutcome.counts.products}</strong> صنف •{' '}
                  <strong>{backupOutcome.counts.customers}</strong> عميل •{' '}
                  <strong>{backupOutcome.counts.sales}</strong> فاتورة •{' '}
                  <strong>{backupOutcome.counts.customer_payments}</strong> سند قبض •{' '}
                  <strong>{backupOutcome.counts.expenses}</strong> مصروف
                </p>
                <p className="font-mono text-[9.5px] opacity-80 break-all" dir="ltr">
                  SHA-256: {backupOutcome.fileSha256.slice(0, 20)}…
                </p>
              </div>
            )}
          </div>

          {/* Update message & release notes */}
          <div className="text-xs leading-relaxed space-y-1.5">
            <p className={isDarkMode ? 'text-gray-200' : 'text-gray-700'}>
              {config.message ||
                'يتوفر إصدار جديد من التطبيق يحتوي على تحسينات مهمة وإصلاحات لضمان استقرار التطبيق.'}
            </p>
            <p className={`text-[11px] font-semibold ${isDarkMode ? 'text-emerald-300' : 'text-emerald-900'}`}>
              بعد تثبيت الإصدار الجديد، يمكنك استعادة ملفك من «الإعدادات ← النسخ الاحتياطي ← استرجاع من ملف» أو عبر Google Drive.
            </p>
          </div>

          {config.releaseNotes && (
            <div
              className={`rounded-2xl border p-3 text-[11px] leading-relaxed ${
                isDarkMode
                  ? 'border-emerald-900/70 bg-emerald-950/35 text-emerald-100'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-950'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold mb-1">
                <Sparkles className="w-3.5 h-3.5 text-[#C9A961]" />
                <span>أبرز ما في التحديث:</span>
              </div>
              <p className="whitespace-pre-line">{config.releaseNotes}</p>
            </div>
          )}

          <div
            className={`rounded-xl border px-3 py-2 text-[11px] flex items-center justify-between gap-2 ${
              isDarkMode
                ? 'border-white/10 bg-white/5 text-gray-300'
                : 'border-gray-200 bg-gray-50 text-gray-700'
            }`}
          >
            <span>الإصدار المثبت: <strong dir="ltr">{installedVersionCode}</strong></span>
            <span>الحد الأدنى المطلوب: <strong dir="ltr">{config.minimumVersionCode}</strong></span>
          </div>

          {retryNotice && (
            <div
              role="status"
              className="rounded-xl border border-amber-400/70 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-100"
            >
              {retryNotice}
            </div>
          )}

          {/* Actions */}
          <div className="space-y-2 pt-0.5">
            <a
              href={safeDownloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="force_update_download_button"
              className="w-full min-h-[48px] rounded-xl bg-[#0B3D2E] hover:bg-[#14523E] text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-md transition active:scale-[0.99]"
            >
              <Download className="w-4 h-4 text-[#C9A961]" />
              <span>تحديث التطبيق الآن</span>
            </a>

            <button
              type="button"
              disabled={retrying}
              onClick={() => void handleRetryClick()}
              data-testid="force_update_retry_button"
              className={`w-full min-h-[44px] rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition disabled:opacity-50 ${
                isDarkMode
                  ? 'border-emerald-800/80 text-gray-200 hover:bg-white/5'
                  : 'border-gray-300 text-gray-800 hover:bg-gray-50'
              }`}
            >
              <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
              <span>{retrying ? 'جارٍ إعادة التحقق…' : 'إعادة المحاولة'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface OptionalUpdateBannerProps {
  config: AppUpdateConfig;
  onDismiss: () => void;
}

export const OptionalUpdateBanner: React.FC<OptionalUpdateBannerProps> = ({
  config,
  onDismiss,
}) => {
  const safeDownloadUrl = isAllowedOfficialDownloadUrl(config.downloadUrl)
    ? config.downloadUrl
    : DEFAULT_OFFICIAL_DOWNLOAD_URL;

  const optionalNoticeText =
    config.message ||
    'ننصحك بتحديث التطبيق إلى الإصدار الجديد للاستفادة من التحسينات الجديدة وحماية بيانات متجرك. إذا كنت تستخدم إصداراً قديماً، احفظ نسخة احتياطية من بياناتك قبل الانتقال، خاصة إذا ظهرت مشكلة اختلاف توقيع التطبيق.';

  return (
    <div
      dir="rtl"
      className="bg-[#0B3D2E] text-white border-b-2 border-[#C9A961]/80 px-3 py-2.5 flex flex-col gap-2 shrink-0"
      role="status"
      data-testid="optional_update_banner"
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-extrabold text-[#C9A961]">
            يتوفر إصدار جديد من بقالتي برو
          </p>
          <span className="text-[10px] opacity-80 shrink-0" dir="ltr">
            build {config.latestVersionCode}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-white/90">
          {optionalNoticeText}
        </p>
      </div>
      <div className="flex items-center justify-end gap-2 shrink-0">
        <button
          type="button"
          onClick={onDismiss}
          data-testid="optional_update_later_button"
          className="min-h-[36px] rounded-lg border border-white/25 px-3 py-1.5 text-[11px] font-bold text-white/90 hover:bg-white/10 transition"
        >
          لاحقاً
        </button>
        <a
          href={safeDownloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="optional_update_download_button"
          className="min-h-[36px] rounded-lg bg-[#C9A961] text-[#0B3D2E] px-3.5 py-1.5 text-[11px] font-extrabold flex items-center gap-1.5 hover:bg-[#d6b76f] transition"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>تحديث التطبيق</span>
        </a>
      </div>
    </div>
  );
};
