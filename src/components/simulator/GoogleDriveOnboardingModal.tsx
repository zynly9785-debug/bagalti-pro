/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AlertTriangle, Cloud, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';
import { googleDriveBackup } from '../../services/googleDriveBackupInstance.ts';
import { toUserArabicDriveError } from '../../services/googleDriveBackupService.ts';
import { db } from '../../db/sqlite-simulation.ts';

interface GoogleDriveOnboardingModalProps {
  isOpen: boolean;
  accountScopeKey: string;
  onDismiss: () => void;
  onConnected: () => void;
}

function appendUniqueKey(existing: string[] | undefined, key: string): string[] {
  const list = Array.isArray(existing) ? existing : [];
  if (!key || list.includes(key)) return list;
  return [...list, key];
}

export const GoogleDriveOnboardingModal: React.FC<GoogleDriveOnboardingModalProps> = ({
  isOpen,
  accountScopeKey,
  onDismiss,
  onConnected,
}) => {
  const { isDarkMode } = useTheme();
  const [step, setStep] = useState<'prompt' | 'warning'>('prompt');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  if (!isOpen) return null;

  const markPromptShown = (deferred: boolean) => {
    const prefs = db.getSharedPreferences();
    db.saveSharedPreferences({
      google_drive_prompt_shown_keys: appendUniqueKey(prefs.google_drive_prompt_shown_keys, accountScopeKey),
      ...(deferred
        ? {
            google_drive_deferred_keys: appendUniqueKey(prefs.google_drive_deferred_keys, accountScopeKey),
          }
        : {}),
    });
  };

  const handleLinkDrive = async () => {
    setErrorMsg('');
    setBusy(true);
    try {
      const status = await googleDriveBackup.buildStatus();
      if (!status.available) {
        setErrorMsg('ربط Google Drive متاح عبر تطبيق أندرويد. يمكنك تفعيله لاحقاً من الإعدادات → النسخ الاحتياطي السحابي.');
        return;
      }
      const res = await googleDriveBackup.connect(false);
      markPromptShown(false);
      if (res.initialUploadError) {
        setErrorMsg(res.initialUploadError);
      }
      setStep('prompt');
      onConnected();
    } catch (err) {
      setErrorMsg(toUserArabicDriveError(err, 'connect').message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSkip = () => {
    markPromptShown(true);
    setStep('prompt');
    setErrorMsg('');
    onDismiss();
  };

  const surfaceCls = isDarkMode
    ? 'bg-[#121B17] text-gray-100 border-emerald-900/80'
    : 'bg-white text-gray-900 border-emerald-900/15';

  const subtleTextCls = isDarkMode ? 'text-gray-300' : 'text-gray-600';

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drive-onboarding-title"
    >
      <div className={`w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden ${surfaceCls}`}>
        {step === 'prompt' ? (
          <>
            <div className="bg-[#0B3D2E] text-white px-5 py-4 flex items-center justify-between border-b border-[#C9A961]/50">
              <div className="flex items-center gap-2.5">
                <Cloud className="h-5 w-5 text-[#C9A961] shrink-0" />
                <h2 id="drive-onboarding-title" className="text-sm font-bold">
                  احمِ بيانات متجرك على Google Drive
                </h2>
              </div>
              <button
                type="button"
                aria-label="ربط لاحقاً"
                disabled={busy}
                onClick={() => {
                  setErrorMsg('');
                  setStep('warning');
                }}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-white/80 hover:bg-white/10 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className={`rounded-xl border p-3.5 text-xs leading-relaxed flex items-start gap-2.5 ${
                isDarkMode
                  ? 'border-emerald-800/70 bg-emerald-950/40 text-emerald-100'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-950'
              }`}>
                <ShieldCheck className="h-5 w-5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                <p>
                  اربط حساب Google Drive لحفظ نسخة أولية كاملة، وعملياتك اليومية، ونسخاً أسبوعية تلقائية
                  مباشرة في حسابك الشخصي دون حذف تلقائي للنسخ السابقة.
                </p>
              </div>

              <ul className={`text-xs space-y-2 leading-relaxed pr-1 ${subtleTextCls}`}>
                <li>• حفظ فوري ومشفر ومعزول لكل متجر في مجلده الخاص.</li>
                <li>• استعادة سريعة عند تغيير الهاتف أو إعادة تثبيت التطبيق.</li>
                <li>• يعمل التطبيق محلياً حتى دون إنترنت وتتم المزامنة عند عودته.</li>
              </ul>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-400/70 bg-red-50 dark:bg-red-950/50 p-3 text-xs font-semibold text-red-800 dark:text-red-200 leading-relaxed"
                >
                  {errorMsg}
                </div>
              )}

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleLinkDrive()}
                  className="w-full min-h-[48px] rounded-xl bg-[#0B3D2E] hover:bg-[#14523E] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition disabled:opacity-50"
                >
                  {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Cloud className="h-4 w-4 text-[#C9A961]" />}
                  <span>{busy ? 'جارٍ ربط Google Drive…' : 'ربط Google Drive'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setErrorMsg('');
                    setStep('warning');
                  }}
                  className={`w-full min-h-[48px] rounded-xl border text-sm font-bold transition disabled:opacity-40 ${
                    isDarkMode
                      ? 'border-emerald-900/80 text-gray-200 hover:bg-white/5'
                      : 'border-gray-300 text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  ربط لاحقاً
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="bg-amber-600 text-white px-5 py-4 flex items-center gap-2.5">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h2 id="drive-onboarding-title" className="text-sm font-bold leading-snug">
                ⚠️ تنبيه مهم بشأن حماية بيانات متجرك
              </h2>
            </div>

            <div className="p-5 space-y-4 text-xs leading-relaxed">
              <p className="font-semibold">
                عند المتابعة دون ربط حساب Google Drive، ستبقى بيانات متجرك محفوظة على هذا الهاتف فقط، وقد يؤدي أي من الحالات التالية إلى فقدانها نهائياً:
              </p>

              <ul className={`space-y-2 rounded-xl border p-3.5 ${
                isDarkMode
                  ? 'border-amber-800/70 bg-amber-950/35 text-amber-100'
                  : 'border-amber-200 bg-amber-50 text-amber-950'
              }`}>
                <li>• تلف الهاتف أو فقدانه أو سرقته.</li>
                <li>• حذف التطبيق أو مسح بياناته من إعدادات النظام.</li>
                <li>• إعادة ضبط المصنع أو تعطل ذاكرة الجهاز.</li>
                <li>• تغيير الهاتف إلى جهاز جديد دون وجود نسخة سحابية.</li>
                <li>• عدم وجود نسخة احتياطية يمكن استعادة المتجر منها عند الطوارئ.</li>
              </ul>

              <p className={`rounded-xl border p-3 text-[11px] font-medium ${
                isDarkMode
                  ? 'border-white/10 bg-white/5 text-gray-200'
                  : 'border-gray-200 bg-gray-50 text-gray-700'
              }`}>
                إخلاء مسؤولية: تبقى مسؤولية تفعيل النسخ الاحتياطي السحابي وحماية بيانات المتجر على عاتق المستخدم ما لم يقم بربط حساب Google Drive، ويمكنك ربطه في أي وقت من الإعدادات → النسخ الاحتياطي السحابي.
              </p>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-400/70 bg-red-50 dark:bg-red-950/50 p-3 text-xs font-semibold text-red-800 dark:text-red-200"
                >
                  {errorMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleLinkDrive()}
                  className="min-h-[48px] rounded-xl bg-[#0B3D2E] hover:bg-[#14523E] text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {busy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Cloud className="h-4 w-4 text-[#C9A961]" />}
                  <span>ربط Google Drive</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleConfirmSkip}
                  className={`min-h-[48px] rounded-xl border text-xs font-bold transition disabled:opacity-40 ${
                    isDarkMode
                      ? 'border-amber-700/70 text-amber-200 hover:bg-amber-950/40'
                      : 'border-amber-300 text-amber-900 hover:bg-amber-50'
                  }`}
                >
                  متابعة دون ربط
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
