import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpLeft,
  BarChart3,
  BookOpen,
  ChevronDown,
  ChevronUp,
  FileText,
  Home,
  Lightbulb,
  LogIn,
  Package,
  PlusCircle,
  RotateCcw,
  Search,
  Settings,
  ShoppingCart,
  UserPlus,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';
import { APP_VERSION } from '../../utils/appRules.ts';
import {
  APP_USER_GUIDE_SCREENS,
  GUIDE_CATEGORIES,
  filterUserGuideScreens,
  type GuideCategoryId,
  type GuideScreenId,
} from '../../data/userGuideData.ts';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onNavigateScreen?: (screen: string, params?: Record<string, unknown>) => void;
}

const SCREEN_ICONS: Record<GuideScreenId, React.ComponentType<{ className?: string }>> = {
  login: LogIn,
  register: UserPlus,
  dashboard: Home,
  pos: ShoppingCart,
  inventory: Package,
  addProduct: PlusCircle,
  customers: Users,
  statement: FileText,
  returns: RotateCcw,
  expenses: Wallet,
  reports: BarChart3,
  settings: Settings,
};

export const QuickUserGuideModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onNavigateScreen,
}) => {
  const { isDarkMode, theme } = useTheme();
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<GuideCategoryId>('all');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({
    dashboard: true,
    pos: true,
  });

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const filteredScreens = useMemo(
    () => filterUserGuideScreens(searchQuery, activeCategory),
    [searchQuery, activeCategory]
  );

  const isSearching = searchQuery.trim().length > 0;
  const allFilteredExpanded =
    filteredScreens.length > 0 &&
    filteredScreens.every((item) => isSearching || Boolean(expandedIds[item.id]));

  if (!isOpen) return null;

  const toggleCard = (id: GuideScreenId) => {
    setExpandedIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const handleToggleAll = () => {
    if (allFilteredExpanded) {
      setExpandedIds({});
      return;
    }
    const next: Record<string, boolean> = { ...expandedIds };
    filteredScreens.forEach((item) => {
      next[item.id] = true;
    });
    setExpandedIds(next);
  };

  const handleJump = (targetScreen: string, targetParams?: Record<string, unknown>) => {
    onClose();
    if (onNavigateScreen) {
      onNavigateScreen(targetScreen, targetParams);
    }
  };

  return (
    <div
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-guide-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`${theme.cardBg} ${theme.textPrimary} w-full max-w-2xl max-h-[90vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden ${
          isDarkMode ? 'border-gray-700' : 'border-emerald-900/15'
        }`}
      >
        {/* Header */}
        <header className="bg-[#0B3D2E] text-white px-4 py-3.5 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/10 border border-[#C9A961]/40 flex items-center justify-center shrink-0">
              <BookOpen className="w-5 h-5 text-[#C9A961]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 id="quick-guide-title" className="text-sm sm:text-base font-bold truncate">
                  دليل الاستخدام السريع
                </h2>
                <span className="rounded-md bg-[#C9A961]/20 border border-[#C9A961]/40 px-1.5 py-0.5 text-[10px] font-mono text-[#F4E3B2]">
                  v{APP_VERSION}
                </span>
              </div>
              <p className="text-[11px] text-emerald-100/85 truncate">
                شرح تفاعلي لجميع شاشات تطبيق بقالتي برو ({APP_USER_GUIDE_SCREENS.length} شاشة)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الدليل"
            className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {/* Search & Category Filters */}
        <div
          className={`px-4 py-3 border-b space-y-2.5 shrink-0 ${
            isDarkMode ? 'border-gray-800 bg-gray-900/60' : 'border-gray-100 bg-gray-50/80'
          }`}
        >
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-gray-400 absolute right-3 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث باسم الشاشة أو الميزة (باركود، طابعة، آجل، مرتجع)..."
              className={`w-full rounded-xl border pr-9 pl-8 py-2 text-xs outline-none transition ${
                isDarkMode
                  ? 'bg-gray-950 border-gray-700 text-gray-100 placeholder:text-gray-500 focus:border-emerald-500'
                  : 'bg-white border-gray-200 text-gray-900 placeholder:text-gray-400 focus:border-emerald-700'
              }`}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="مسح البحث"
                className="absolute left-2.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 flex-1">
              {GUIDE_CATEGORIES.map((category) => {
                const active = activeCategory === category.id;
                return (
                  <button
                    key={category.id}
                    type="button"
                    onClick={() => setActiveCategory(category.id)}
                    className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-bold border transition ${
                      active
                        ? 'bg-[#0B3D2E] text-white border-[#0B3D2E]'
                        : isDarkMode
                        ? 'bg-gray-900 border-gray-700 text-gray-300 hover:bg-gray-800'
                        : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    {category.label}
                  </button>
                );
              })}
            </div>

            {!isSearching && filteredScreens.length > 0 && (
              <button
                type="button"
                onClick={handleToggleAll}
                className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-bold border transition ${
                  isDarkMode
                    ? 'border-gray-700 text-emerald-300 hover:bg-gray-800'
                    : 'border-emerald-200 text-emerald-800 hover:bg-emerald-50'
                }`}
              >
                {allFilteredExpanded ? 'طي الكل' : 'عرض الكل'}
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Screen Cards */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-2.5">
          {filteredScreens.length === 0 ? (
            <div
              className={`rounded-2xl border p-6 text-center space-y-2 ${
                isDarkMode ? 'border-gray-800 bg-gray-900/50' : 'border-gray-200 bg-gray-50'
              }`}
            >
              <p className="text-xs font-bold">لا توجد شاشة مطابقة لبحثك «{searchQuery}»</p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActiveCategory('all');
                }}
                className="rounded-lg bg-[#0B3D2E] text-white px-3 py-1.5 text-[11px] font-bold"
              >
                عرض جميع الشاشات
              </button>
            </div>
          ) : (
            filteredScreens.map((screen) => {
              const Icon = SCREEN_ICONS[screen.id];
              const isExpanded = isSearching || Boolean(expandedIds[screen.id]);

              return (
                <article
                  key={screen.id}
                  className={`rounded-2xl border transition overflow-hidden ${
                    isDarkMode
                      ? 'border-gray-800 bg-gray-900/70'
                      : 'border-gray-200 bg-white shadow-xs'
                  }`}
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => toggleCard(screen.id)}
                    className={`w-full px-3.5 py-3 flex items-center justify-between gap-3 text-right transition ${
                      isDarkMode ? 'hover:bg-gray-800/70' : 'hover:bg-emerald-50/50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-7 h-7 rounded-lg bg-[#0B3D2E] text-[#C9A961] text-[11px] font-mono font-bold flex items-center justify-center shrink-0">
                        {screen.order}
                      </span>
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          isDarkMode
                            ? 'bg-emerald-950/80 text-emerald-300'
                            : 'bg-emerald-50 text-emerald-800'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-xs sm:text-sm font-bold truncate">{screen.title}</h3>
                        <p className={`text-[11px] truncate ${theme.textSecondary}`}>
                          {screen.subtitle}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`hidden sm:inline-block rounded-md px-2 py-0.5 text-[10px] font-bold ${
                          isDarkMode
                            ? 'bg-gray-800 text-gray-300'
                            : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        {screen.categoryLabel}
                      </span>
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4 text-gray-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-gray-400" />
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div
                      className={`px-3.5 pb-3.5 pt-2.5 border-t space-y-3 ${
                        isDarkMode
                          ? 'border-gray-800 bg-gray-950/40'
                          : 'border-gray-100 bg-gray-50/50'
                      }`}
                    >
                      <p className={`text-xs leading-relaxed ${theme.textSecondary}`}>
                        {screen.summary}
                      </p>

                      <div className="space-y-1.5">
                        <h4 className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                          خطوات الاستخدام:
                        </h4>
                        <ol className="space-y-1.5">
                          {screen.steps.map((step, index) => (
                            <li key={index} className="flex items-start gap-2 text-xs leading-relaxed">
                              <span
                                className={`mt-0.5 w-4 h-4 rounded-md text-[10px] font-bold flex items-center justify-center shrink-0 ${
                                  isDarkMode
                                    ? 'bg-emerald-900/70 text-emerald-200'
                                    : 'bg-emerald-100 text-emerald-900'
                                }`}
                              >
                                {index + 1}
                              </span>
                              <span>{step}</span>
                            </li>
                          ))}
                        </ol>
                      </div>

                      {screen.tips.length > 0 && (
                        <div
                          className={`rounded-xl border p-2.5 space-y-1 ${
                            isDarkMode
                              ? 'border-amber-700/40 bg-amber-950/30 text-amber-100'
                              : 'border-amber-200 bg-amber-50/80 text-amber-950'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-[11px] font-bold">
                            <Lightbulb className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                            <span>نصيحة سريعة</span>
                          </div>
                          {screen.tips.map((tip, idx) => (
                            <p key={idx} className="text-[11px] leading-relaxed">
                              {tip}
                            </p>
                          ))}
                        </div>
                      )}

                      {screen.targetScreen && onNavigateScreen && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => handleJump(screen.targetScreen!, screen.targetParams)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B3D2E] hover:bg-[#0f513d] text-white px-3 py-1.5 text-[11px] font-bold transition"
                          >
                            <span>{screen.targetLabel || 'فتح الشاشة'}</span>
                            <ArrowUpLeft className="w-3.5 h-3.5 text-[#C9A961]" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>

        {/* Footer */}
        <footer
          className={`px-4 py-2.5 border-t flex items-center justify-between gap-2 shrink-0 ${
            isDarkMode ? 'border-gray-800 bg-gray-900/80' : 'border-gray-100 bg-gray-50'
          }`}
        >
          <span className={`text-[11px] ${theme.textSecondary}`}>
            عرض {filteredScreens.length} من أصل {APP_USER_GUIDE_SCREENS.length} شاشة
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-[#0B3D2E] hover:bg-[#0f513d] text-white px-4 py-2 text-xs font-bold transition"
          >
            إغلاق الدليل
          </button>
        </footer>
      </div>
    </div>
  );
};
