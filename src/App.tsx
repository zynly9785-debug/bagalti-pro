/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Code2,
  Moon,
  Smartphone,
  Sun,
  Download,
} from 'lucide-react';
import { ThemeProvider, useTheme } from './context/ThemeContext.tsx';
import { VoiceRecorderProvider } from './context/VoiceRecorderContext.tsx';
import { db } from './db/sqlite-simulation.ts';
import { isSupabaseConfigured } from './supabaseClient.ts';
import {
  checkAppUpdate,
  type AppUpdateConfig,
} from './services/appUpdateService.ts';
import { AndroidPhoneFrame } from './components/simulator/AndroidPhoneFrame.tsx';
import { StoreBottomNavigation } from './components/simulator/StoreBottomNavigation.tsx';
import { ActiveRecordingBar } from './components/simulator/ActiveRecordingBar.tsx';
import { ForceUpdateScreen } from './components/simulator/ForceUpdateScreen.tsx';
import { OwnerSecretDialog } from './components/simulator/OwnerSecretDialog.tsx';
import { PublishModal } from './components/PublishModal.tsx';
import { AndroidCodeInspector } from './components/code-inspector/AndroidCodeInspector.tsx';
import { DesktopScreenSidebar, MobileScreenSwitcherButton } from './components/ScreenSwitcher.tsx';
import { LoginScreen } from './components/simulator/screens/LoginScreen.tsx';
import { RegisterScreen } from './components/simulator/screens/RegisterScreen.tsx';
import { DashboardScreen } from './components/simulator/screens/DashboardScreen.tsx';
import { PosScreen } from './components/simulator/screens/PosScreen.tsx';
import { InventoryScreen } from './components/simulator/screens/InventoryScreen.tsx';
import { AddProductScreen } from './components/simulator/screens/AddProductScreen.tsx';
import { CustomersScreenAdvanced } from './components/simulator/screens/CustomersScreenAdvanced.tsx';
import { StatementScreen } from './components/simulator/screens/StatementScreen.tsx';
import { ReportsScreen } from './components/simulator/screens/ReportsScreen.tsx';
import { ExpensesScreen } from './components/simulator/screens/ExpensesScreen.tsx';
import { ReturnsScreen } from './components/simulator/screens/ReturnsScreen.tsx';
import { SettingsScreen } from './components/simulator/screens/SettingsScreen.tsx';
import { OwnerScreen } from './components/simulator/screens/OwnerScreen.tsx';
import { CloudOwnerScreen } from './components/simulator/screens/CloudOwnerScreen.tsx';
import { VoiceNotesScreen } from './components/simulator/screens/VoiceNotesScreen.tsx';

const BUILD_VERSION_NAME = '1.5.0';
const BUILD_VERSION_CODE = 104;

const STORE_NAV_SCREENS = new Set([
  'dashboard',
  'pos',
  'inventory',
  'addProduct',
  'customers',
  'statement',
  'reports',
  'expenses',
  'returns',
  'settings',
  'voiceNotes',
]);

type ScreenParams = Record<string, unknown>;

function useIsDesktopViewport(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.matchMedia('(min-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

const PHONE_NATURAL_WIDTH = 400;
const PHONE_NATURAL_HEIGHT = 800;

function ScaledPhoneStage({ children }: { children: React.ReactNode }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.82);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const updateScale = () => {
      const availW = Math.max(220, el.clientWidth - 16);
      const availH = Math.max(300, el.clientHeight - 16);
      const next = Math.min(1, availW / PHONE_NATURAL_WIDTH, availH / PHONE_NATURAL_HEIGHT);
      setScale(Math.max(0.42, Math.min(0.92, Number(next.toFixed(3)))));
    };

    updateScale();
    const ro = new ResizeObserver(updateScale);
    ro.observe(el);
    window.addEventListener('resize', updateScale);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateScale);
    };
  }, []);

  const scaledW = Math.round(PHONE_NATURAL_WIDTH * scale);
  const scaledH = Math.round(PHONE_NATURAL_HEIGHT * scale);

  return (
    <div ref={stageRef} className="flex h-full min-h-0 flex-1 items-center justify-center overflow-hidden">
      <div
        className="relative shrink-0"
        style={{ width: `${scaledW}px`, height: `${scaledH}px` }}
      >
        <div
          dir="ltr"
          className="absolute left-0 top-0"
          style={{
            width: `${PHONE_NATURAL_WIDTH}px`,
            height: `${PHONE_NATURAL_HEIGHT}px`,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          <div dir="rtl" className="h-full w-full">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

function BaqalatyAppContent() {
  const { isDarkMode, toggleDarkMode, theme } = useTheme();
  const isNative = Capacitor.isNativePlatform();
  const isDesktopViewport = useIsDesktopViewport();

  const [workspaceTab, setWorkspaceTab] = useState<'preview' | 'code'>('preview');
  const [isPublishOpen, setIsPublishOpen] = useState(false);
  const [isOwnerDoorOpen, setIsOwnerDoorOpen] = useState(false);
  const [forceUpdateState, setForceUpdateState] = useState<{
    config: AppUpdateConfig;
    installedVersionCode: number;
  } | null>(null);

  const [activeStoreId, setActiveStoreId] = useState<number>(() => {
    const prefs = db.getSharedPreferences();
    if (prefs.store_id && db.findUserById(prefs.store_id)) {
      return prefs.store_id;
    }
    return 1;
  });

  const [currentScreen, setCurrentScreen] = useState<string>(() => {
    const prefs = db.getSharedPreferences();
    if (prefs.store_id && db.findUserById(prefs.store_id)) {
      return 'dashboard';
    }
    return 'login';
  });

  const [screenHistory, setScreenHistory] = useState<string[]>([]);
  const [screenParams, setScreenParams] = useState<ScreenParams>({});
  const [isSuspended, setIsSuspended] = useState<boolean>(() => {
    const prefs = db.getSharedPreferences();
    if (prefs.store_id) {
      const user = db.findUserById(prefs.store_id);
      if (user) return user.status === 'suspended';
    }
    return Boolean(prefs.is_suspended_flag);
  });
  const [suspensionReason, setSuspensionReason] = useState<string | null>(() => {
    const prefs = db.getSharedPreferences();
    if (prefs.store_id) {
      return db.findUserById(prefs.store_id)?.suspension_reason ?? null;
    }
    return null;
  });

  const runUpdateCheck = async (): Promise<boolean> => {
    const decision = await checkAppUpdate();
    if (decision.status === 'force') {
      setForceUpdateState({
        config: decision.config,
        installedVersionCode: decision.installedVersionCode,
      });
      return false;
    }
    setForceUpdateState(null);
    return true;
  };

  useEffect(() => {
    if (isNative) {
      void runUpdateCheck();
    }
  }, [isNative]);

  const handleNavigate = (screen: string, params: ScreenParams = {}) => {
    const prefs = db.getSharedPreferences();
    if (prefs.store_id && db.findUserById(prefs.store_id)) {
      setActiveStoreId(prefs.store_id);
      const user = db.findUserById(prefs.store_id);
      if (user && params.isSuspended === undefined) {
        setIsSuspended(user.status === 'suspended');
        setSuspensionReason(user.suspension_reason ?? null);
      }
    }

    if (typeof params.isSuspended === 'boolean') {
      setIsSuspended(params.isSuspended);
    }
    if (params.suspension_reason !== undefined) {
      setSuspensionReason((params.suspension_reason as string | null) ?? null);
    }

    if (screen === 'login' || screen === 'dashboard') {
      setScreenHistory([]);
    } else if (screen !== currentScreen) {
      setScreenHistory((prev) => [...prev.slice(-12), currentScreen]);
    }

    setScreenParams(params);
    setCurrentScreen(screen);

    const viewport = document.getElementById('android-screen-viewport');
    if (viewport) {
      viewport.scrollTop = 0;
    }
  };

  const handleBack = () => {
    if (screenHistory.length > 0) {
      const prevScreen = screenHistory[screenHistory.length - 1];
      setScreenHistory((prev) => prev.slice(0, -1));
      setCurrentScreen(prevScreen);
      setScreenParams({});
      return;
    }
    if (currentScreen !== 'login' && currentScreen !== 'dashboard') {
      const prefs = db.getSharedPreferences();
      const target = prefs.store_id && db.findUserById(prefs.store_id) ? 'dashboard' : 'login';
      handleNavigate(target);
    }
  };

  const handleHome = () => {
    const prefs = db.getSharedPreferences();
    const target = prefs.store_id && db.findUserById(prefs.store_id) ? 'dashboard' : 'login';
    handleNavigate(target);
  };

  const handleJumpToScreen = (screenId: string) => {
    setWorkspaceTab('preview');
    if (screenId === 'statement') {
      const firstCustomer = db.getCustomers(activeStoreId)[0];
      handleNavigate('statement', {
        customerId: firstCustomer?.id ?? 0,
        customerName: firstCustomer?.name ?? 'عميل للمعاينة',
        customerPhone: firstCustomer?.phone,
        totalDebt: firstCustomer?.total_debt ?? 0,
      });
      return;
    }
    handleNavigate(screenId);
  };

  if (forceUpdateState) {
    return (
      <ForceUpdateScreen
        config={forceUpdateState.config}
        installedVersionCode={forceUpdateState.installedVersionCode}
        onRetry={runUpdateCheck}
      />
    );
  }

  const showBottomNavigation = STORE_NAV_SCREENS.has(currentScreen);

  const renderScreen = () => {
    switch (currentScreen) {
      case 'login':
        return (
          <LoginScreen
            onNavigate={handleNavigate}
            onOpenOwnerDoor={() => setIsOwnerDoorOpen(true)}
          />
        );
      case 'register':
        return <RegisterScreen onNavigate={handleNavigate} />;
      case 'dashboard':
        return (
          <DashboardScreen
            storeId={activeStoreId}
            isSuspended={isSuspended}
            suspensionReason={suspensionReason}
            showBottomNavigation={false}
            onNavigate={handleNavigate}
          />
        );
      case 'pos':
        return (
          <PosScreen
            storeId={activeStoreId}
            isSuspended={isSuspended}
            onNavigate={handleNavigate}
          />
        );
      case 'inventory':
        return <InventoryScreen storeId={activeStoreId} onNavigate={handleNavigate} />;
      case 'addProduct':
        return (
          <AddProductScreen
            storeId={activeStoreId}
            initialBarcode={typeof screenParams.initialBarcode === 'string' ? screenParams.initialBarcode : undefined}
            onNavigate={handleNavigate}
          />
        );
      case 'customers':
        return (
          <CustomersScreenAdvanced
            storeId={activeStoreId}
            onNavigate={handleNavigate}
            onBack={() => handleNavigate('dashboard')}
          />
        );
      case 'statement':
        return (
          <StatementScreen
            storeId={activeStoreId}
            customerId={Number(screenParams.customerId) || 0}
            customerName={String(screenParams.customerName || 'العميل')}
            customerPhone={typeof screenParams.customerPhone === 'string' ? screenParams.customerPhone : undefined}
            totalDebt={Number(screenParams.totalDebt) || 0}
            onNavigate={handleNavigate}
          />
        );
      case 'reports':
        return <ReportsScreen storeId={activeStoreId} onNavigate={handleNavigate} />;
      case 'expenses':
        return <ExpensesScreen storeId={activeStoreId} onNavigate={handleNavigate} />;
      case 'returns':
        return (
          <ReturnsScreen
            storeId={activeStoreId}
            initialCustomerId={typeof screenParams.initialCustomerId === 'number' ? screenParams.initialCustomerId : undefined}
            onNavigate={handleNavigate}
          />
        );
      case 'settings':
        return (
          <SettingsScreen
            storeId={activeStoreId}
            initialSection={typeof screenParams.section === 'string' ? (screenParams.section as never) : undefined}
            initialOpenPasswordModal={Boolean(screenParams.openPasswordModal)}
            onNavigate={handleNavigate}
          />
        );
      case 'owner':
        return <OwnerScreen onNavigate={handleNavigate} />;
      case 'cloudOwner':
        return <CloudOwnerScreen onNavigate={handleNavigate} />;
      case 'voiceNotes':
        return <VoiceNotesScreen storeId={activeStoreId} onNavigate={handleNavigate} />;
      default:
        return (
          <LoginScreen
            onNavigate={handleNavigate}
            onOpenOwnerDoor={() => setIsOwnerDoorOpen(true)}
          />
        );
    }
  };

  const bottomNavNode = showBottomNavigation ? (
    <StoreBottomNavigation activeScreen={currentScreen} onNavigate={handleNavigate} />
  ) : null;

  const persistentBottomNode = (
    <>
      <ActiveRecordingBar
        onOpenVoiceNotes={() => handleJumpToScreen('voiceNotes')}
        isOnVoiceNotesScreen={currentScreen === 'voiceNotes'}
      />
      {bottomNavNode}
    </>
  );

  if (isNative) {
    return (
      <VoiceRecorderProvider storeId={activeStoreId}>
        <div
          dir="rtl"
          className={`flex h-dvh w-full flex-col overflow-hidden transition-colors duration-300 ${theme.screenBg}`}
        >
          <div id="android-screen-viewport" className="relative flex flex-1 w-full flex-col overflow-y-auto">
            {renderScreen()}
          </div>
          {persistentBottomNode}
          <OwnerSecretDialog
            isOpen={isOwnerDoorOpen}
            onClose={() => setIsOwnerDoorOpen(false)}
            onSuccess={() => {
              setIsOwnerDoorOpen(false);
              handleNavigate(isSupabaseConfigured ? 'cloudOwner' : 'owner');
            }}
          />
        </div>
      </VoiceRecorderProvider>
    );
  }

  const lockToViewport = isDesktopViewport && workspaceTab === 'preview';

  return (
    <VoiceRecorderProvider storeId={activeStoreId}>
    <div
      dir="rtl"
      className={`w-full transition-colors duration-300 ${
        lockToViewport ? 'flex h-dvh flex-col overflow-hidden' : 'min-h-screen'
      } ${isDarkMode ? 'bg-[#09120F] text-gray-100' : 'bg-[#F2EFE7] text-slate-900'}`}
    >
      {/* Clean top workspace header (hidden on small mobile so phone uses full viewport) */}
      <header
        className={`hidden md:flex shrink-0 sticky top-0 z-50 items-center justify-between border-b px-5 py-2 backdrop-blur-md ${
          isDarkMode
            ? 'border-white/10 bg-[#0B1D17]/95 text-white'
            : 'border-[#0B3D2E]/10 bg-[#0B3D2E] text-white'
        }`}
      >
        <div className="flex items-center gap-3">
          <img
            src="/assets/aistudio/file_0000000083c08211aa41021f4ced65a1_ffc5d54c.png"
            alt="شعار بقالتي برو"
            className="h-9 w-9 rounded-xl border border-[#C9A961]/70 object-cover shadow-sm"
          />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-black leading-tight">بقالتي برو</h1>
              <span className="rounded-md bg-[#C9A961] px-2 py-0.5 text-[10px] font-black text-[#0B3D2E]">
                v{BUILD_VERSION_NAME} • بناء {BUILD_VERSION_CODE}
              </span>
            </div>
            <p className="text-[11px] text-emerald-100/80">
              معاينة البناء الرئيسي لنظام إدارة البقالة ونقاط البيع
            </p>
          </div>
        </div>

        <nav aria-label="أوضاع العرض" className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setWorkspaceTab('preview')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
              workspaceTab === 'preview'
                ? 'bg-[#C9A961] text-[#0B3D2E] shadow-sm'
                : 'bg-white/10 text-white hover:bg-white/15'
            }`}
          >
            <Smartphone className="h-4 w-4" />
            <span>المعاينة</span>
          </button>

          <button
            type="button"
            onClick={() => setWorkspaceTab('code')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
              workspaceTab === 'code'
                ? 'bg-[#C9A961] text-[#0B3D2E] shadow-sm'
                : 'bg-white/10 text-white hover:bg-white/15'
            }`}
          >
            <Code2 className="h-4 w-4" />
            <span>ملفات الأندرويد</span>
          </button>

          <button
            type="button"
            onClick={() => setIsPublishOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#C9A961]/40 bg-white/10 px-3 py-1.5 text-xs font-bold text-[#F5D989] transition hover:bg-white/15"
          >
            <Download className="h-4 w-4" />
            <span>النشر و APK</span>
          </button>

          <button
            type="button"
            onClick={toggleDarkMode}
            aria-label={isDarkMode ? 'التبديل للوضع الفاتح' : 'التبديل للوضع الداكن'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 text-white transition hover:bg-white/20"
          >
            {isDarkMode ? <Sun className="h-4 w-4 text-[#F5D989]" /> : <Moon className="h-4 w-4" />}
          </button>
        </nav>
      </header>

      {/* Main Content */}
      <main className={lockToViewport ? 'min-h-0 w-full flex-1' : 'w-full'}>
        {workspaceTab === 'code' ? (
          <div className="mx-auto max-w-6xl p-4 md:p-6">
            <AndroidCodeInspector />
          </div>
        ) : isDesktopViewport ? (
          <div className="mx-auto flex h-full max-w-6xl items-center justify-center gap-5 overflow-hidden px-4 py-2">
            <DesktopScreenSidebar
              activeScreen={currentScreen}
              isDarkMode={isDarkMode}
              onSelectScreen={handleJumpToScreen}
            />
            <ScaledPhoneStage>
              <AndroidPhoneFrame
                currentScreenName={currentScreen}
                bottomNavigation={persistentBottomNode}
                fixedSize
                onBack={handleBack}
                onHome={handleHome}
                onRecents={handleHome}
              >
                {renderScreen()}
              </AndroidPhoneFrame>
            </ScaledPhoneStage>
          </div>
        ) : (
          <div className={`relative flex h-dvh w-full flex-col overflow-hidden ${theme.screenBg}`}>
            <MobileScreenSwitcherButton
              activeScreen={currentScreen}
              isDarkMode={isDarkMode}
              onSelectScreen={handleJumpToScreen}
            />
            <div id="android-screen-viewport" className="relative flex flex-1 w-full flex-col overflow-y-auto">
              {renderScreen()}
            </div>
            {persistentBottomNode}
          </div>
        )}
      </main>

      <OwnerSecretDialog
        isOpen={isOwnerDoorOpen}
        onClose={() => setIsOwnerDoorOpen(false)}
        onSuccess={() => {
          setIsOwnerDoorOpen(false);
          handleNavigate(isSupabaseConfigured ? 'cloudOwner' : 'owner');
        }}
      />

      <PublishModal
        isOpen={isPublishOpen}
        onClose={() => setIsPublishOpen(false)}
        onSwitchToCodeTab={() => {
          setIsPublishOpen(false);
          setWorkspaceTab('code');
        }}
      />
    </div>
    </VoiceRecorderProvider>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <BaqalatyAppContent />
    </ThemeProvider>
  );
}
