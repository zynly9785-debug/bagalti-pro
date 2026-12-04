/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  X,
  Copy,
  Check,
  ExternalLink,
  Smartphone,
  Download,
  Terminal,
  Sparkles,
  CheckCircle2,
  KeyRound,
  ShieldAlert,
  FolderCode,
  ArrowDownToLine,
} from 'lucide-react';
import { APP_VERSION, OFFICIAL_APK_DOWNLOAD_URL } from '../utils/appRules.ts';

interface PublishModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSwitchToCodeTab: () => void;
  initialTab?: 'download' | 'apk' | 'owner' | 'link';
}

export const PublishModal: React.FC<PublishModalProps> = ({
  isOpen,
  onClose,
  initialTab = 'download',
}) => {
  const [activeTab, setActiveTab] = useState<'download' | 'apk' | 'owner' | 'link'>(initialTab);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  if (!isOpen) return null;

  const githubReleasesUrl = 'https://github.com/zynly9785-debug/bagalti-pro/releases';
  const buildCommand = `cd BagaltiPro && chmod +x ./gradlew && ./gradlew testDebugUnitTest assembleRelease`;

  const handleCopyCommand = () => {
    navigator.clipboard.writeText(buildCommand);
    setCopiedCommand(true);
    setTimeout(() => setCopiedCommand(false), 2500);
  };

  const handleCopyDownloadUrl = () => {
    navigator.clipboard.writeText(OFFICIAL_APK_DOWNLOAD_URL);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2500);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-[#FAF8F3] border-2 border-[#C9A961] rounded-3xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-2xl flex flex-col text-right">
        {/* Header */}
        <div className="bg-[#0B3D2E] text-white p-5 rounded-t-[22px] flex items-center justify-between border-b border-[#C9A961]/40 sticky top-0 z-10 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full overflow-hidden bg-[#080D22] border-2 border-[#C9A961] shadow-md shrink-0">
              <img
                src="/assets/aistudio/bagalati-pro-logo_d67f6f1e.jpg"
                alt="بروفايل التطبيق"
                className="w-full h-full object-cover scale-[1.14]"
              />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>بقالتي برو • بوابة الإصدار الرسمي APK</span>
                <span className="bg-[#C9A961] text-[#0B3D2E] text-[10px] font-black px-2 py-0.5 rounded-full">
                  الإصدار {APP_VERSION}
                </span>
              </h2>
              <p className="text-xs text-emerald-200/80">
                تطبيق أندرويد أصلي (Kotlin + Room Offline-First) مرتبط بـ Supabase
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Selection */}
        <div className="p-3 bg-emerald-950/5 border-b border-gray-200 flex flex-wrap gap-2 sticky top-[73px] z-10 backdrop-blur-md">
          <button
            onClick={() => setActiveTab('download')}
            className={`flex-1 min-w-[140px] py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition ${
              activeTab === 'download'
                ? 'bg-[#0B3D2E] text-white shadow-md'
                : 'bg-white hover:bg-gray-100 text-gray-700 border border-gray-200'
            }`}
          >
            <Download className="w-4 h-4 text-[#C9A961]" />
            <span>1. التحميل الرسمي وروابط الإصدار</span>
          </button>

          <button
            onClick={() => setActiveTab('apk')}
            className={`flex-1 min-w-[140px] py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition ${
              activeTab === 'apk'
                ? 'bg-[#0B3D2E] text-white shadow-md'
                : 'bg-white hover:bg-gray-100 text-gray-700 border border-gray-200'
            }`}
          >
            <Smartphone className="w-4 h-4 text-[#C9A961]" />
            <span>2. بناء APK وتوقيعه ونشره</span>
          </button>

          <button
            onClick={() => setActiveTab('owner')}
            className={`flex-1 min-w-[140px] py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition ${
              activeTab === 'owner'
                ? 'bg-[#0B3D2E] text-white shadow-md'
                : 'bg-white hover:bg-gray-100 text-gray-700 border border-gray-200'
            }`}
          >
            <KeyRound className="w-4 h-4 text-[#C9A961]" />
            <span>3. إدارة المالك والأمان</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 sm:p-6 space-y-6">
          {/* TAB 1: OFFICIAL DOWNLOAD */}
          {activeTab === 'download' && (
            <div className="space-y-5">
              <div className="bg-emerald-50 border-2 border-emerald-300 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-extrabold text-sm text-[#0B3D2E] flex items-center gap-2">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    <span>قناة التنزيل الرسمية المستقرة (Baqalaty Pro v{APP_VERSION})</span>
                  </h3>
                  <span className="text-[10px] font-bold bg-emerald-700 text-white px-2.5 py-0.5 rounded-full">
                    com.grocery.pos
                  </span>
                </div>
                <p className="text-xs text-gray-700 leading-relaxed">
                  يتم تحديث ملف <code className="font-mono font-bold">baqalaty.apk</code> على الرابط الرسمي الثابت عند تشغيل سير عمل النشر في GitHub Actions مع الحفاظ الكامل على بيانات المتاجر والمشتركين.
                </p>
              </div>

              {/* Official Supabase Storage Download Card */}
              <div className="bg-gradient-to-r from-emerald-950 to-[#0B3D2E] text-white border-2 border-[#C9A961] rounded-2xl p-5 shadow-lg space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-10 h-10 rounded-xl bg-[#C9A961] text-[#0B3D2E] flex items-center justify-center font-black">
                      <Smartphone className="w-6 h-6" />
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-white">
                        الرابط الرسمي المباشر لتطبيق الأندرويد (baqalaty.apk)
                      </h4>
                      <span className="text-[11px] text-emerald-200">
                        Supabase Storage (Baqalati-Pro / APK) • الإصدار {APP_VERSION}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="p-2.5 bg-black/30 border border-white/15 rounded-xl flex items-center justify-between gap-2 text-xs font-mono text-emerald-100" dir="ltr">
                  <span className="truncate">{OFFICIAL_APK_DOWNLOAD_URL}</span>
                  <button
                    onClick={handleCopyDownloadUrl}
                    className="p-1.5 bg-white/10 hover:bg-white/20 text-white rounded-md shrink-0 transition"
                    title="نسخ الرابط الرسمي"
                  >
                    {copiedUrl ? <Check className="w-3.5 h-3.5 text-[#C9A961]" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <a
                    href={OFFICIAL_APK_DOWNLOAD_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="py-2.5 px-3 bg-[#C9A961] hover:bg-[#b89853] text-[#0B3D2E] font-black text-xs rounded-xl flex items-center justify-center gap-2 transition shadow-md text-center"
                  >
                    <ArrowDownToLine className="w-4 h-4" />
                    <span>تنزيل baqalaty.apk الرسمي</span>
                  </a>
                  <a
                    href={githubReleasesUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="py-2.5 px-3 bg-emerald-800 hover:bg-emerald-900 border border-emerald-600 text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 transition shadow-md text-center"
                  >
                    <ExternalLink className="w-4 h-4 text-[#C9A961]" />
                    <span>إصدارات GitHub Releases</span>
                  </a>
                </div>
              </div>

              {/* Native Source Info */}
              <div className="bg-white border-2 border-emerald-500/40 rounded-2xl p-5 shadow-sm space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-900 flex items-center justify-center font-bold">
                      <FolderCode className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-[#0B3D2E]">
                        المشروع الأصلي الكامل في المستودع (BagaltiPro/)
                      </h4>
                      <span className="text-[11px] text-gray-500">
                        Kotlin 1.9 + Room SQLite Offline-First + Gradle 8.7 + GitHub Actions CI/CD
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: HOW TO BUILD APK */}
          {activeTab === 'apk' && (
            <div className="space-y-4">
              <h4 className="font-extrabold text-sm text-[#0B3D2E] flex items-center gap-2 border-b pb-2">
                <Sparkles className="w-4 h-4 text-[#C9A961]" />
                <span>خطوات البناء والتوقيع والنشر الآلي للإصدار {APP_VERSION}</span>
              </h4>

              <div className="p-4 bg-amber-50/80 rounded-2xl border border-amber-200 space-y-2 text-xs">
                <div className="font-bold text-amber-950 flex items-center justify-between">
                  <span>1. النشر التلقائي الموصى به (GitHub Actions)</span>
                  <span className="bg-amber-200 text-amber-900 px-2 py-0.5 rounded text-[10px]">CI/CD آلي</span>
                </div>
                <ol className="list-decimal list-inside space-y-1.5 text-gray-700 pr-1">
                  <li>أنشئ مفتاح التوقيع المستقل عبر <code className="font-mono font-bold">./scripts/generate_release_keystore.sh</code>.</li>
                  <li>أضف أسرار <code className="font-mono font-bold">ANDROID_KEYSTORE_*</code> و<code className="font-mono font-bold">SUPABASE_*</code> في إعدادات مستودع GitHub.</li>
                  <li>ادفع إلى فرع <code className="font-mono font-bold">main</code> أو شغّل Workflow النشر ليُبنى ويُوقّع ويُرفع إلى Releases وSupabase Storage تلقائياً.</li>
                </ol>
              </div>

              <div className="p-4 bg-gray-100 rounded-2xl border border-gray-200 space-y-2 text-xs">
                <div className="font-bold text-gray-900 flex items-center justify-between">
                  <span>2. البناء المحلي عبر Gradle (يتطلب JDK 17 وAndroid SDK 34)</span>
                  <Terminal className="w-4 h-4 text-gray-600" />
                </div>
                <div className="p-2.5 bg-gray-900 text-emerald-400 font-mono text-xs rounded-xl flex items-center justify-between gap-2 overflow-x-auto" dir="ltr">
                  <span className="truncate">{buildCommand}</span>
                  <button
                    onClick={handleCopyCommand}
                    className="p-1.5 bg-gray-800 hover:bg-gray-700 text-white rounded-md shrink-0 transition"
                  >
                    {copiedCommand ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: OWNER & SECURITY */}
          {activeTab === 'owner' && (
            <div className="space-y-4">
              <div className="bg-amber-50/90 rounded-2xl p-5 border-2 border-amber-300 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-extrabold text-sm text-amber-950 flex items-center gap-2">
                    <ShieldAlert className="w-5 h-5 text-amber-700" />
                    <span>بوابة إدارة مالك التطبيق:</span>
                  </h4>
                  <span className="text-[10px] font-bold bg-[#0B3D2E] text-[#C9A961] px-2 py-0.5 rounded-full">
                    ميزة حصرية للمالك
                  </span>
                </div>
                <p className="text-xs text-gray-700 leading-relaxed">
                  تُتحقق صلاحية الدخول عبر حساب منصة موثّق في Supabase، ولا تُضمّن أي مفاتيح سرية أو كلمات مرور ثابتة داخل ملف APK أو ملفات المصدر.
                </p>

                <div className="bg-white p-3 rounded-xl border border-amber-200 text-xs text-gray-700 space-y-1">
                  <strong className="text-[#0B3D2E] block">صلاحياتك من لوحة المالك:</strong>
                  <ul className="list-disc list-inside space-y-0.5 pr-2 text-gray-600">
                    <li>تفعيل أو تجميد أي متجر مسجل مع استمرار العمل دون إنترنت.</li>
                    <li>تعديل أيام الاشتراك وتثبيت تاريخ التسجيل الأصلي من السحابة.</li>
                    <li>إرسال إشعارات الإدارة ومتابعة الباقات والإحصائيات.</li>
                  </ul>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bg-gray-100/90 p-4 rounded-b-[22px] border-t border-gray-200 flex flex-wrap items-center justify-between gap-3 sticky bottom-0">
          <span className="text-[11px] text-gray-500 font-medium">
            تطبيق بقالتي برو (Baqalaty Pro) © 2026 • الإصدار الرسمي {APP_VERSION}
          </span>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-gray-200 hover:bg-gray-300 text-gray-800 rounded-xl text-xs font-bold transition"
          >
            إغلاق النافذة
          </button>
        </div>
      </div>
    </div>
  );
};
