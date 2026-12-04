import React, { useState } from 'react';
import {
  BarChart3,
  LayoutGrid,
  Package,
  PlusCircle,
  RotateCcw,
  Settings,
  ShoppingCart,
  TrendingUp,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';

interface QuickBottomNavProps {
  currentScreen: string;
  posCartCount: number;
  unreadNotificationsCount: number;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
}

const MORE_SHORTCUTS = [
  { id: 'addProduct', label: 'إضافة منتج', icon: PlusCircle },
  { id: 'returns', label: 'المرتجعات', icon: RotateCcw },
  { id: 'expenses', label: 'المصروفات', icon: Wallet },
  { id: 'reports', label: 'التقارير', icon: BarChart3 },
] as const;

export const QuickBottomNav: React.FC<QuickBottomNavProps> = ({
  currentScreen,
  posCartCount,
  unreadNotificationsCount,
  onNavigate,
}) => {
  const { isDarkMode } = useTheme();
  const [moreOpen, setMoreOpen] = useState(false);

  const isInventoryGroup = currentScreen === 'inventory' || currentScreen === 'addProduct';
  const isCustomersGroup = currentScreen === 'customers' || currentScreen === 'statement';
  const isMoreGroup =
    currentScreen === 'addProduct' ||
    currentScreen === 'returns' ||
    currentScreen === 'expenses' ||
    currentScreen === 'reports';

  const go = (screen: string, params?: Record<string, unknown>) => {
    setMoreOpen(false);
    onNavigate(screen, params);
  };

  const tabClass = (active: boolean) =>
    `relative flex-1 flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xl transition active:scale-95 ${
      active
        ? isDarkMode
          ? 'bg-emerald-950/90 text-[#C9A961] font-bold'
          : 'bg-emerald-50 text-[#0B3D2E] font-bold'
        : isDarkMode
        ? 'text-gray-400 hover:text-gray-100'
        : 'text-gray-500 hover:text-[#0B3D2E]'
    }`;

  return (
    <div dir="rtl" className="relative shrink-0 z-30">
      {moreOpen && (
        <div
          className="fixed inset-0 z-20"
          onClick={() => setMoreOpen(false)}
          aria-hidden="true"
        />
      )}

      {moreOpen && (
        <div
          className={`absolute bottom-full left-2 right-2 mb-2 z-30 rounded-2xl border p-2.5 shadow-2xl ${
            isDarkMode
              ? 'bg-[#121D19] border-emerald-800/80 text-gray-100'
              : 'bg-white border-emerald-900/15 text-gray-900'
          }`}
        >
          <div className="flex items-center justify-between px-1 pb-2 mb-2 border-b border-gray-200/60 dark:border-gray-800">
            <span className="text-[11px] font-bold text-[#C9A961]">انتقال سريع للشاشات</span>
            <button
              type="button"
              onClick={() => setMoreOpen(false)}
              aria-label="إغلاق القائمة"
              className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {MORE_SHORTCUTS.map((item) => {
              const Icon = item.icon;
              const active = currentScreen === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => go(item.id)}
                  className={`flex flex-col items-center justify-center gap-1 rounded-xl border p-2 text-[10px] font-bold transition active:scale-95 ${
                    active
                      ? 'bg-[#0B3D2E] text-white border-[#C9A961]'
                      : isDarkMode
                      ? 'bg-[#182520] border-emerald-900/60 text-gray-200 hover:bg-[#1f3029]'
                      : 'bg-[#FAF8F3] border-gray-200 text-gray-800 hover:bg-emerald-50'
                  }`}
                >
                  <Icon className={`w-4 h-4 ${active ? 'text-[#C9A961]' : 'text-emerald-600 dark:text-emerald-400'}`} />
                  <span className="truncate w-full text-center">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <nav
        aria-label="التنقل السريع بين الشاشات"
        className={`border-t px-1.5 py-1 flex items-center gap-0.5 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] transition-colors ${
          isDarkMode
            ? 'bg-[#101916] border-emerald-950 text-gray-200'
            : 'bg-white border-gray-200 text-gray-700'
        }`}
      >
        <button
          type="button"
          onClick={() => go('dashboard')}
          className={tabClass(currentScreen === 'dashboard')}
        >
          <TrendingUp className="w-4 h-4" />
          <span className="text-[10px] mt-0.5 leading-tight">الرئيسية</span>
        </button>

        <button
          type="button"
          onClick={() => go('pos')}
          className={tabClass(currentScreen === 'pos')}
        >
          <div className="relative">
            <ShoppingCart className="w-4 h-4" />
            {posCartCount > 0 && (
              <span
                title={`عملية بيع جارية (${posCartCount})`}
                className="absolute -top-1.5 -left-2 min-w-[15px] h-[15px] px-1 rounded-full bg-[#C9A961] text-[#0B3D2E] text-[9px] font-black flex items-center justify-center leading-none shadow-xs"
              >
                {posCartCount > 99 ? '99+' : posCartCount}
              </span>
            )}
          </div>
          <span className="text-[10px] mt-0.5 leading-tight">البيع POS</span>
        </button>

        <button
          type="button"
          onClick={() => go('inventory')}
          className={tabClass(isInventoryGroup)}
        >
          <Package className="w-4 h-4" />
          <span className="text-[10px] mt-0.5 leading-tight">المخزون</span>
        </button>

        <button
          type="button"
          onClick={() => go('customers')}
          className={tabClass(isCustomersGroup)}
        >
          <Users className="w-4 h-4" />
          <span className="text-[10px] mt-0.5 leading-tight">العملاء</span>
        </button>

        <button
          type="button"
          onClick={() => go('settings')}
          className={tabClass(currentScreen === 'settings')}
        >
          <div className="relative">
            <Settings className="w-4 h-4" />
            {unreadNotificationsCount > 0 && (
              <span className="absolute -top-1.5 -left-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-red-600 text-white text-[9px] font-bold flex items-center justify-center leading-none">
                {unreadNotificationsCount > 9 ? '9+' : unreadNotificationsCount}
              </span>
            )}
          </div>
          <span className="text-[10px] mt-0.5 leading-tight">الإعدادات</span>
        </button>

        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          className={tabClass(moreOpen || isMoreGroup)}
          aria-expanded={moreOpen}
        >
          <LayoutGrid className="w-4 h-4" />
          <span className="text-[10px] mt-0.5 leading-tight">المزيد</span>
        </button>
      </nav>
    </div>
  );
};
