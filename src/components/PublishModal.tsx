/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  X,
  Copy,
  Check,
  Smartphone,
  Download,
  Terminal,
  Sparkles,
  CheckCircle2,
  KeyRound,
  ShieldAlert,
  FolderCode,
  Code2,
} from 'lucide-react';

interface PublishModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSwitchToCodeTab: () => void;
  initialTab?: 'download' | 'apk' | 'owner' | 'link';
}

export const PublishModal: React.FC<PublishModalProps> = ({
  isOpen,
  onClose,
  onSwitchToCodeTab,
  initialTab = 'download',
}) => {
  const [activeTab, setActiveTab] = useState<'download' | 'apk' | 'owner' | 'link'>(initialTab);
  const [copiedCommand, setCopiedCommand] = useState(false);

  if (!isOpen) return null;

  const buildCommand = `npm ci --legacy-peer-deps && npm run build && npx cap sync android && cd android && ./gradlew assembleDebug`;

  const handleCopyCommand = () => {
    navigator.clipboard.writeText(buildCommand);
    setCopiedCommand(true);
    setTimeout(() => setCopiedCommand(false), 2500);
  };

  return (
    <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-3 sm:p-4 bg-black/75 backdrop-blur-xs animate-in fade-in duration-200 overflow-y-auto overscroll-contain">
      <div className="bg-[#FAF8F3] border-2 border-[#C9A961] rounded-3xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-2xl flex flex-col text-right">
        {/* Header */}
        <div className="bg-[#0B3D2E] text-white p-5 rounded-t-[22px] flex items-center justify-between border-b border-[#C9A961]/40 sticky top-0 z-10 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#C9A961] text-[#0B3D2E] flex items-center justify-center font-black shadow-md">
              <FolderCode className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>بقالتي برو • معلومات البناء والنشر والـ APK</span>
                <span className="bg-[#C9A961] text-[#0B3D2E] text-[10px] font-black px-2 py-0.5 rounded-full">
                  Capacitor + Android
                </span>
              </h2>
              <p className="text-xs text-emerald-200/80">
                البناء الرسمي التلقائي عبر GitHub Actions وملف التطبيق الموقّع com.baqalatypro.pos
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
            <span>1. البناء الرسمي والشفرة</span>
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
            <span>2. طريقة بناء APK وتثبيته</span>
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
            <span>3. بوابة المالك العام</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 sm:p-6 space-y-6">
          {activeTab === 'download' && (
            <div className="space-y-4">
              <div className="bg-emerald-50 border-2 border-emerald-300 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-extrabold text-sm text-[#0B3D2E] flex items-center gap-2">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    <span>بيئة البناء الرسمية المعتمدة (Build Capacitor APK)</span>
                  </h3>
                  <span className="text-[10px] font-bold bg-emerald-700 text-white px-2.5 py-0.5 rounded-full">
                    النسخة النظيفة
                  </span>
                </div>
                <p className="text-xs text-gray-700 leading-relaxed">
                  يتم بناء ملفات <code className="font-mono font-bold">baqalaty-pro-debug.apk</code> و{' '}
                  <code className="font-mono font-bold">baqalaty-pro-release.apk</code> مباشرة من مستودع GitHub الرسمي على الفرع <code className="font-mono font-bold">main</code> عبر Workflow{' '}
                  <code className="font-mono font-bold">.github/workflows/build.yml</code>.
                </p>
              </div>

              <div className="bg-white border-2 border-amber-300 rounded-2xl p-5 shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-900 flex items-center justify-center font-bold">
                      <Code2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-black text-sm text-gray-900">استعراض ملفات الشفرة المرجعية</h4>
                      <span className="text-[11px] text-gray-500">عرض بنية شاشات التطبيق والملفات المدمجة</span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onSwitchToCodeTab}
                  className="w-full py-2.5 px-4 bg-[#0B3D2E] hover:bg-[#134937] text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 transition shadow-md"
                >
                  <FolderCode className="w-4 h-4 text-[#C9A961]" />
                  <span>فتح مستعرض الأكواد</span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'apk' && (
            <div className="space-y-4">
              <h4 className="font-extrabold text-sm text-[#0B3D2E] flex items-center gap-2 border-b pb-2">
                <Sparkles className="w-4 h-4 text-[#C9A961]" />
                <span>خطوات بناء APK من المستودع الرسمي</span>
              </h4>

              <div className="p-4 bg-blue-50/80 rounded-2xl border border-blue-200 space-y-2 text-xs">
                <div className="font-bold text-blue-950 flex items-center justify-between">
                  <span>1. البناء التلقائي عبر GitHub Actions</span>
                  <span className="bg-blue-200 text-blue-900 px-2 py-0.5 rounded text-[10px]">CI/CD</span>
                </div>
                <ol className="list-decimal list-inside space-y-1 text-gray-700 pr-1">
                  <li>افتح تبويب <strong>Actions</strong> في مستودع <code className="font-mono">zynly9785-debug/bagalti-pro</code>.</li>
                  <li>اختر Workflow باسم <strong>Build Capacitor APK</strong>.</li>
                  <li>شغّل البناء على الفرع <strong>main</strong> (مع تفعيل خيار Release عند الحاجة للنسخة الموقعة).</li>
                  <li>حمّل ملفات APK من قسم <strong>Artifacts</strong> بعد اكتمال البناء.</li>
                </ol>
              </div>

              <div className="p-4 bg-gray-100 rounded-2xl border border-gray-200 space-y-2 text-xs">
                <div className="font-bold text-gray-900 flex items-center justify-between">
                  <span>2. البناء المحلي (Node 24 + JDK 21 + Android SDK 36)</span>
                  <span className="bg-gray-200 text-gray-800 px-2 py-0.5 rounded text-[10px]">سطر الأوامر</span>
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
                  تُتحقق صلاحية الدخول عبر حساب منصة موثّق في Supabase، ولا توجد كلمة مرور أو إجابة استرداد ثابتة داخل التطبيق.
                </p>

                <div className="bg-white p-3 rounded-xl border border-amber-200 text-xs text-gray-700">
                  <strong className="text-[#0B3D2E]">الأمان:</strong> لا تُضمّن بيانات اعتماد الإدارة في ملف APK أو ملفات المصدر. يجب إنشاء حساب المنصة وتعيين صلاحية platform_owner من لوحة Supabase الموثوقة.
                </div>

                <div className="bg-white p-3 rounded-xl border border-amber-200 text-xs text-gray-700 space-y-1">
                  <strong className="text-[#0B3D2E] block">صلاحياتك من لوحة المالك:</strong>
                  <ul className="list-disc list-inside space-y-0.5 pr-2 text-gray-600">
                    <li>تفعيل أو تجميد أي متجر مسجل.</li>
                    <li>تعديل أيام الاشتراك وتصفيرها أو تمديدها بحرية تامة.</li>
                    <li>إدارة وتعديل أسعار الباقات الشهرية والسنوية.</li>
                    <li>الاطلاع على إحصائيات النظام الشاملة.</li>
                  </ul>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bg-gray-100/90 p-4 rounded-b-[22px] border-t border-gray-200 flex flex-wrap items-center justify-between gap-3 sticky bottom-0">
          <span className="text-[11px] text-gray-500 font-medium">
            تطبيق بقالتي برو (Baqalaty Pro) © 2026 • نسخة الإنتاج النظيفة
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
