import React, { useState } from 'react';
import {
  BarChart3,
  FileSpreadsheet,
  Home,
  Mic,
  MoreHorizontal,
  Package,
  Receipt,
  RotateCcw,
  Settings,
  ShoppingCart,
  Users,
  X,
} from 'lucide-react';

interface StoreBottomNavigationProps {
  activeScreen: string;
  onNavigate: (screen: string) => void;
}

const mainItems = [
  { screen: 'dashboard', label: 'الرئيسية', Icon: Home },
  { screen: 'pos', label: 'البيع POS', Icon: ShoppingCart },
  { screen: 'inventory', label: 'المخزون', Icon: Package },
  { screen: 'customers', label: 'العملاء', Icon: Users },
  { screen: 'settings', label: 'الإعدادات', Icon: Settings },
] as const;

const moreItems = [
  { screen: 'reports', label: 'التقارير', Icon: BarChart3 },
  { screen: 'expenses', label: 'المصروفات', Icon: Receipt },
  { screen: 'returns', label: 'المرتجعات', Icon: RotateCcw },
  { screen: 'voiceNotes', label: 'التسجيلات', Icon: Mic },
] as const;

const moreScreens = new Set(moreItems.map((item) => item.screen));

export const StoreBottomNavigation: React.FC<StoreBottomNavigationProps> = ({
  activeScreen,
  onNavigate,
}) => {
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const selectedMainScreen = activeScreen === 'addProduct'
    ? 'inventory'
    : activeScreen === 'statement'
      ? 'customers'
      : activeScreen;
  const isMoreActive = moreScreens.has(activeScreen as (typeof moreItems)[number]['screen']);

  const selectScreen = (screen: string) => {
    setIsMoreOpen(false);
    onNavigate(screen);
  };

  return (
    <div className="relative z-30 shrink-0">
      {isMoreOpen && (
        <>
          <button
            type="button"
            aria-label="إغلاق قائمة المزيد"
            onClick={() => setIsMoreOpen(false)}
            className="fixed inset-0 z-30 bg-black/25"
          />
          <section
            id="store-more-navigation"
            aria-label="شاشات إضافية"
            className="bp-enter-up absolute bottom-full inset-x-3 z-40 mb-2 rounded-2xl border border-[#C9A961]/30 bg-[#0B3D2E]/[0.98] p-3 text-white shadow-2xl backdrop-blur-xl"
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <div>
                <h2 className="text-sm font-extrabold">المزيد من المتجر</h2>
                <p className="mt-0.5 text-[11px] text-emerald-100/70">انتقل مباشرة إلى الشاشة المطلوبة</p>
              </div>
              <button
                type="button"
                aria-label="إغلاق القائمة"
                onClick={() => setIsMoreOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-white transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {moreItems.map(({ screen, label, Icon }) => {
                const isActive = activeScreen === screen;
                return (
                  <button
                    key={screen}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => selectScreen(screen)}
                    className={`bp-pressable flex flex-col items-center justify-center gap-1.5 rounded-xl border p-2 text-center text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${
                      isActive
                        ? 'border-[#C9A961]/70 bg-[#C9A961]/15 text-[#F5D989]'
                        : 'border-white/10 bg-white/[0.06] text-white hover:bg-white/[0.12]'
                    }`}
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10">
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="text-[11px] font-bold">{label}</span>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 flex items-center gap-1.5 px-1 text-[10px] leading-5 text-emerald-100/60">
              <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" />
              تبويبات الرئيسية والبيع والمخزون والعملاء والإعدادات مثبتة دائماً للتنقل السريع.
            </p>
          </section>
        </>
      )}

      <nav
        aria-label="التنقل الرئيسي في المتجر"
        className="bp-brand-nav relative z-30 px-0.5 pt-1 text-white shadow-[0_-8px_28px_rgba(4,20,14,0.22)] backdrop-blur-xl"
        style={{ paddingBottom: 'max(0.375rem, env(safe-area-inset-bottom))' }}
      >
        <div className="grid grid-cols-6 gap-0.5">
          {mainItems.map(({ screen, label, Icon }) => {
            const isActive = selectedMainScreen === screen;
            return (
              <button
                key={screen}
                type="button"
                aria-label={label}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => selectScreen(screen)}
                className={`bp-pressable relative flex min-h-12 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1 text-[9.5px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${
                  isActive ? 'bg-white/12 text-[#F5D989] ring-1 ring-[#C9A961]/30' : 'text-white/70 hover:bg-white/[0.07] hover:text-white'
                }`}
              >
                {isActive && <span aria-hidden="true" className="absolute top-0.5 h-0.5 w-6 rounded-full bg-[#C9A961]" />}
                <Icon className={`h-4.5 w-4.5 shrink-0 ${isActive ? 'stroke-[2.4] text-[#F5D989]' : ''}`} />
                <span className="leading-tight text-center truncate max-w-full px-0.5">{label}</span>
              </button>
            );
          })}

          <button
            type="button"
            aria-label="المزيد من الشاشات"
            aria-expanded={isMoreOpen}
            aria-controls="store-more-navigation"
            aria-current={isMoreActive ? 'page' : undefined}
            onClick={() => setIsMoreOpen((open) => !open)}
            className={`bp-pressable relative flex min-h-12 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1 text-[9.5px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${
              isMoreOpen || isMoreActive ? 'bg-white/12 text-[#F5D989] ring-1 ring-[#C9A961]/30' : 'text-white/70 hover:bg-white/[0.07] hover:text-white'
            }`}
          >
            {(isMoreOpen || isMoreActive) && <span aria-hidden="true" className="absolute top-0.5 h-0.5 w-6 rounded-full bg-[#C9A961]" />}
            {isMoreOpen ? <X className="h-4.5 w-4.5 shrink-0" /> : <MoreHorizontal className="h-4.5 w-4.5 shrink-0" />}
            <span className="leading-tight text-center">المزيد</span>
          </button>
        </div>
      </nav>
    </div>
  );
};
