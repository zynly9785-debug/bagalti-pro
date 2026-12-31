/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Cloud,
  FileText,
  Home,
  LayoutGrid,
  LogIn,
  Mic,
  Package,
  PlusCircle,
  Receipt,
  RotateCcw,
  Settings,
  ShieldCheck,
  ShoppingCart,
  UserPlus,
  Users,
  X,
} from 'lucide-react';

export interface PreviewScreenItem {
  id: string;
  label: string;
  group: string;
  Icon: React.ComponentType<{ className?: string }>;
}

export const PREVIEW_SCREENS: PreviewScreenItem[] = [
  { id: 'login', label: 'تسجيل الدخول', group: 'الحساب والتشغيل', Icon: LogIn },
  { id: 'register', label: 'إنشاء حساب', group: 'الحساب والتشغيل', Icon: UserPlus },
  { id: 'dashboard', label: 'الرئيسية', group: 'الحساب والتشغيل', Icon: Home },
  { id: 'voiceNotes', label: 'التسجيلات الصوتية', group: 'الحساب والتشغيل', Icon: Mic },
  { id: 'pos', label: 'نقطة البيع POS', group: 'البيع والمخزون', Icon: ShoppingCart },
  { id: 'inventory', label: 'المخزون', group: 'البيع والمخزون', Icon: Package },
  { id: 'addProduct', label: 'إضافة صنف', group: 'البيع والمخزون', Icon: PlusCircle },
  { id: 'returns', label: 'المرتجعات', group: 'البيع والمخزون', Icon: RotateCcw },
  { id: 'customers', label: 'العملاء والديون', group: 'العملاء والمالية', Icon: Users },
  { id: 'statement', label: 'كشف حساب عميل', group: 'العملاء والمالية', Icon: FileText },
  { id: 'expenses', label: 'المصروفات', group: 'العملاء والمالية', Icon: Receipt },
  { id: 'reports', label: 'التقارير', group: 'العملاء والمالية', Icon: BarChart3 },
  { id: 'settings', label: 'الإعدادات', group: 'الإعدادات والإدارة', Icon: Settings },
  { id: 'owner', label: 'إدارة المالك (محلي)', group: 'الإعدادات والإدارة', Icon: ShieldCheck },
  { id: 'cloudOwner', label: 'إدارة المالك (سحابي)', group: 'الإعدادات والإدارة', Icon: Cloud },
];

const SCREEN_GROUPS = [
  'الحساب والتشغيل',
  'البيع والمخزون',
  'العملاء والمالية',
  'الإعدادات والإدارة',
];

interface ScreenSwitcherProps {
  activeScreen: string;
  isDarkMode: boolean;
  onSelectScreen: (screenId: string) => void;
}

export const DesktopScreenSidebar: React.FC<ScreenSwitcherProps> = ({
  activeScreen,
  isDarkMode,
  onSelectScreen,
}) => {
  const currentIndex = Math.max(
    0,
    PREVIEW_SCREENS.findIndex((s) => s.id === activeScreen),
  );
  const currentItem = PREVIEW_SCREENS[currentIndex];
  const prevItem = PREVIEW_SCREENS[(currentIndex - 1 + PREVIEW_SCREENS.length) % PREVIEW_SCREENS.length];
  const nextItem = PREVIEW_SCREENS[(currentIndex + 1) % PREVIEW_SCREENS.length];

  return (
    <aside
      aria-label="التنقل بين جميع شاشات التطبيق"
      className={`flex max-h-full w-full md:w-[255px] shrink-0 flex-col overflow-hidden rounded-2xl border p-2.5 shadow-sm ${
        isDarkMode
          ? 'border-white/10 bg-[#0D1E18] text-gray-100'
          : 'border-[#0B3D2E]/15 bg-white text-slate-900'
      }`}
    >
      <div className={`mb-2 flex shrink-0 items-center justify-between border-b pb-1.5 ${isDarkMode ? 'border-white/10' : 'border-slate-100'}`}>
        <div className="flex items-center gap-2">
          <span className="flex h-6.5 w-6.5 items-center justify-center rounded-lg bg-[#0B3D2E] text-[#F5D989]">
            <LayoutGrid className="h-3.5 w-3.5" />
          </span>
          <div>
            <h2 className="text-[11px] font-black leading-tight">شاشات التطبيق ({PREVIEW_SCREENS.length})</h2>
            <p className={`text-[10px] leading-tight ${isDarkMode ? 'text-emerald-200/70' : 'text-slate-500'}`}>
              الحالية: {currentItem.label}
            </p>
          </div>
        </div>
        <span className={`font-mono text-[10px] font-bold ${isDarkMode ? 'text-[#C9A961]' : 'text-[#0B3D2E]'}`}>
          {currentIndex + 1}/{PREVIEW_SCREENS.length}
        </span>
      </div>

      <div className="mb-2 grid shrink-0 grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => onSelectScreen(prevItem.id)}
          className={`flex items-center justify-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-bold transition ${
            isDarkMode
              ? 'border-white/10 bg-white/5 text-gray-200 hover:bg-white/10'
              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-emerald-50 hover:text-[#0B3D2E]'
          }`}
        >
          <ChevronRight className="h-3.5 w-3.5" />
          <span>السابقة</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectScreen(nextItem.id)}
          className={`flex items-center justify-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-bold transition ${
            isDarkMode
              ? 'border-white/10 bg-white/5 text-gray-200 hover:bg-white/10'
              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-emerald-50 hover:text-[#0B3D2E]'
          }`}
        >
          <span>التالية</span>
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pl-0.5">
        {SCREEN_GROUPS.map((group) => (
          <div key={group}>
            <p className={`mb-1 px-1 text-[10px] font-extrabold ${isDarkMode ? 'text-[#C9A961]/90' : 'text-[#0B3D2E]/70'}`}>
              {group}
            </p>
            <div className="grid grid-cols-2 md:grid-cols-1 gap-1">
              {PREVIEW_SCREENS.filter((s) => s.group === group).map(({ id, label, Icon }) => {
                const isActive = activeScreen === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => onSelectScreen(id)}
                    className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-right text-xs font-bold transition ${
                      isActive
                        ? 'bg-[#0B3D2E] text-[#F5D989] shadow-sm'
                        : isDarkMode
                          ? 'text-gray-200 hover:bg-white/10'
                          : 'text-slate-700 hover:bg-emerald-50 hover:text-[#0B3D2E]'
                    }`}
                  >
                    <Icon className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-[#F5D989]' : 'text-[#C9A961]'}`} />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
};

export const MobileScreenSwitcherButton: React.FC<ScreenSwitcherProps> = ({
  activeScreen,
  isDarkMode,
  onSelectScreen,
}) => {
  const [open, setOpen] = useState(false);
  const currentItem = PREVIEW_SCREENS.find((s) => s.id === activeScreen);

  const pick = (screenId: string) => {
    setOpen(false);
    onSelectScreen(screenId);
  };

  return (
    <>
      <div
        className={`shrink-0 flex items-center justify-between border-b px-3 py-1.5 text-[11px] ${
          isDarkMode
            ? 'border-white/10 bg-[#071611] text-emerald-100'
            : 'border-[#C9A961]/30 bg-[#07291F] text-emerald-50'
        }`}
      >
        <span className="truncate font-bold text-emerald-100/90">
          الشاشة: {currentItem?.label ?? activeScreen}
        </span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="عرض جميع الشاشات"
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#C9A961]/60 bg-[#0B3D2E] px-2 py-0.5 text-[11px] font-bold text-[#F5D989] active:scale-95"
        >
          <LayoutGrid className="h-3 w-3" />
          <span>الشاشات ({PREVIEW_SCREENS.length})</span>
        </button>
      </div>

      {open && (
        <div
          className="fixed inset-0 z-[90] flex items-end justify-center bg-black/60 backdrop-blur-xs"
          onClick={() => setOpen(false)}
        >
          <section
            aria-label="قائمة جميع شاشات التطبيق"
            onClick={(e) => e.stopPropagation()}
            className={`max-h-[82dvh] w-full rounded-t-3xl border-t-2 border-[#C9A961] p-4 shadow-2xl flex flex-col ${
              isDarkMode ? 'bg-[#0D1E18] text-gray-100' : 'bg-[#FAF8F3] text-slate-900'
            }`}
          >
            <div className="mb-3 flex items-center justify-between border-b border-[#C9A961]/30 pb-2.5">
              <div>
                <h2 className="text-sm font-black">التنقل بين جميع الشاشات</h2>
                <p className={`text-[11px] ${isDarkMode ? 'text-emerald-200/70' : 'text-slate-500'}`}>
                  اختر أي شاشة للانتقال إليها مباشرةً
                </p>
              </div>
              <button
                type="button"
                aria-label="إغلاق قائمة الشاشات"
                onClick={() => setOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/10 hover:bg-black/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 pb-2">
              {SCREEN_GROUPS.map((group) => (
                <div key={group}>
                  <p className={`mb-1.5 text-[11px] font-extrabold ${isDarkMode ? 'text-[#C9A961]' : 'text-[#0B3D2E]'}`}>
                    {group}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {PREVIEW_SCREENS.filter((s) => s.group === group).map(({ id, label, Icon }) => {
                      const isActive = activeScreen === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-current={isActive ? 'page' : undefined}
                          onClick={() => pick(id)}
                          className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-right text-xs font-bold transition ${
                            isActive
                              ? 'border-[#C9A961] bg-[#0B3D2E] text-[#F5D989]'
                              : isDarkMode
                                ? 'border-white/10 bg-white/5 text-gray-100'
                                : 'border-slate-200 bg-white text-slate-800'
                          }`}
                        >
                          <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-[#F5D989]' : 'text-[#C9A961]'}`} />
                          <span className="truncate">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </>
  );
};
