/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Download, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';
import {
  DEFAULT_OFFICIAL_DOWNLOAD_URL,
  isAllowedOfficialDownloadUrl,
  type AppUpdateConfig,
} from '../../services/appUpdateService.ts';

interface ForceUpdateScreenProps {
  config: AppUpdateConfig;
  installedVersionCode: number;
  onRetry: () => Promise<boolean>;
}

export const ForceUpdateScreen: React.FC<ForceUpdateScreenProps> = ({
  config,
  installedVersionCode,
  onRetry,
}) => {
  const { isDarkMode } = useTheme();
  const [retrying, setRetrying] = useState(false);
  const [retryNotice, setRetryNotice] = useState('');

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
        setRetryNotice('لا يزال التحديث مطلوباً للاستمرار. يرجى تنزيل وتثبيت الإصدار الجديد.');
      }
    } catch {
      setRetryNotice('تعذر التحقق الآن. تأكد من اتصالك بالإنترنت ثم حاول مرة أخرى.');
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      dir="rtl"
      className={`min-h-[100dvh] w-full flex items-center justify-center p-4 ${
        isDarkMode
          ? 'bg-[#0A110E] text-gray-100'
          : 'bg-[#FAF8F3] text-gray-900'
      }`}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="force-update-title"
    >
      <div
        className={`w-full max-w-md rounded-3xl border shadow-2xl overflow-hidden ${
          isDarkMode
            ? 'bg-[#121B17] border-emerald-900/80'
            : 'bg-white border-emerald-900/15'
        }`}
      >
        {/* Top brand bar */}
        <div className="bg-[#0B3D2E] text-white px-6 py-6 text-center border-b-2 border-[#C9A961] space-y-2">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-[#14523E] border border-[#C9A961]/70 flex items-center justify-center shadow-inner">
            <Download className="w-7 h-7 text-[#C9A961]" />
          </div>
          <p className="text-[11px] font-bold text-[#C9A961] tracking-wide">
            بقالتي برو محاسبك الأمين
          </p>
          <h1 id="force-update-title" className="text-xl font-extrabold">
            تحديث جديد مطلوب
          </h1>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          <div className="text-sm leading-relaxed space-y-2">
            <p className="font-bold">عزيزي مستخدم بقالتي برو،</p>
            <p className={isDarkMode ? 'text-gray-200' : 'text-gray-700'}>
              {config.message ||
                'يتوفر إصدار جديد من التطبيق يحتوي على تحسينات مهمة وإصلاحات لضمان استقرار التطبيق وتوافقه مع الخدمات الحديثة.'}
            </p>
            <p className={`text-xs font-semibold ${isDarkMode ? 'text-emerald-300' : 'text-emerald-900'}`}>
              للاستمرار في استخدام بقالتي برو، يرجى تثبيت الإصدار الجديد فوق النسخة الحالية دون حذف التطبيق.
            </p>
          </div>

          {config.releaseNotes && (
            <div
              className={`rounded-2xl border p-3.5 text-xs leading-relaxed ${
                isDarkMode
                  ? 'border-emerald-900/70 bg-emerald-950/35 text-emerald-100'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-950'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold mb-1">
                <Sparkles className="w-3.5 h-3.5 text-[#C9A961]" />
                <span>أبرز ما في التحديث:</span>
              </div>
              <p>{config.releaseNotes}</p>
            </div>
          )}

          <div
            className={`rounded-xl border px-3.5 py-2.5 text-[11px] flex items-center justify-between gap-2 ${
              isDarkMode
                ? 'border-white/10 bg-white/5 text-gray-300'
                : 'border-gray-200 bg-gray-50 text-gray-700'
            }`}
          >
            <span>الإصدار المثبت: <strong dir="ltr">{installedVersionCode}</strong></span>
            <span>الحد الأدنى المطلوب: <strong dir="ltr">{config.minimumVersionCode}</strong></span>
          </div>

          <div
            className={`rounded-xl border px-3 py-2 text-[11px] flex items-start gap-2 leading-relaxed ${
              isDarkMode
                ? 'border-emerald-800/60 bg-emerald-950/25 text-emerald-200'
                : 'border-emerald-200/80 bg-emerald-50/60 text-emerald-900'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
            <span>
              تثبيت التحديث فوق التطبيق الحالي يحافظ على جميع بيانات متجرك وعملائك وديونك وربط Google Drive.
            </span>
          </div>

          {retryNotice && (
            <div
              role="status"
              className="rounded-xl border border-amber-400/70 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-100"
            >
              {retryNotice}
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <a
              href={safeDownloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="force_update_download_button"
              className="w-full min-h-[50px] rounded-xl bg-[#0B3D2E] hover:bg-[#14523E] text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-md transition active:scale-[0.99]"
            >
              <Download className="w-4 h-4 text-[#C9A961]" />
              <span>تحديث التطبيق الآن</span>
            </a>

            <button
              type="button"
              disabled={retrying}
              onClick={() => void handleRetryClick()}
              data-testid="force_update_retry_button"
              className={`w-full min-h-[48px] rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition disabled:opacity-50 ${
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

  return (
    <div
      dir="rtl"
      className="bg-[#0B3D2E] text-white border-b border-[#C9A961]/70 px-3 py-2 flex items-center justify-between gap-2 shrink-0"
      role="status"
    >
      <div className="min-w-0 text-[11px] leading-snug">
        <span className="font-bold text-[#C9A961]">تحديث جديد متاح</span>
        <span className="mx-1.5 opacity-80">•</span>
        <span className="opacity-95">الإصدار {config.latestVersionCode} جاهز للتنزيل.</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <a
          href={safeDownloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-[36px] rounded-lg bg-[#C9A961] text-[#0B3D2E] px-3 py-1.5 text-[11px] font-extrabold flex items-center"
        >
          تحديث الآن
        </a>
        <button
          type="button"
          aria-label="إخفاء إشعار التحديث"
          onClick={onDismiss}
          className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-white/10 flex items-center justify-center"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
