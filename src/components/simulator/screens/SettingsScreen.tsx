import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Store,
  Palette,
  ShoppingCart,
  Shield,
  Database,
  Printer,
  Package,
  Headphones,
  Info,
  Download,
  Upload,
  Sun,
  Moon,
  CheckCircle2,
  PhoneCall,
  MessageSquare,
  Send,
  Bell,
  ClipboardList,
  Share2,
  LogOut,
  AlertTriangle,
  RefreshCw,
  Bluetooth,
  Search,
  Cloud,
  Mic,
  Cpu,
} from 'lucide-react';
import JSZip from 'jszip';
import { db } from '../../../db/sqlite-simulation.ts';
import { getSubscriptionStatus, formatCurrency } from '../../../utils/pureLogic.ts';
import { DEFAULT_PAYMENT_REMINDER_TEMPLATE, renderCustomPaymentReminderTemplate } from '../../../utils/customerLogic.ts';
import {
  APP_VERSION,
  OWNER_SUPPORT_PHONE,
  OWNER_SUPPORT_WHATSAPP_DIGITS,
  buildAppShareMessage,
  buildPackageActivationMessage,
  computeInventoryAudit,
} from '../../../utils/appRules.ts';
import type { StoreNotification, SubscriptionPackage } from '../../../types/index.ts';
import { useTheme } from '../../../context/ThemeContext.tsx';
import {
  saveBiometricCredentials,
  clearBiometricCredentials,
  createLocalBackup,
  shareBackupEverywhere,
  shareTextEverywhere,
} from '../../../utils/nativeServices.ts';
import {
  changeMerchantPassword,
  signOutMerchantSession,
  updateCloudStoreProfile,
} from '../../../services/authService.ts';
import {
  fetchCloudStorageUsage,
  type StoreStorageUsageReport,
} from '../../../services/syncService.ts';
import { getCachedOrFetchSubscriptionPackages } from '../../../services/subscriptionService.ts';
import {
  NOTIFICATION_RELAY_PREFIX,
  isNotificationRelayPackage,
  markAllCloudNotificationsRead,
  markCloudNotificationRead,
  subscribeToStoreNotifications,
  syncCloudStoreNotifications,
} from '../../../services/notificationsService.ts';
import { supabase } from '../../../supabaseClient.ts';
import {
  connectBluetoothPrinterAction,
  disconnectBluetoothPrinter,
  openBluetoothAppSettings,
  discoverNearbyPrintersAction,
  openBluetoothSettingsAction,
  searchPairedPrintersAction,
  testPrintBluetoothPrinterAction,
  translateBluetoothError,
  type PairedBluetoothDevice,
} from '../../../services/bluetoothPrinter.ts';
import {
  dailyLocalSync,
  downloadDailySyncFileOffline,
  mergeSanitizedRestoreState,
  type DailyBackupFileSummary,
  type DailySyncStatusSnapshot,
} from '../../../services/dailyLocalSyncService.ts';
import { executeSafeRestore } from '../../../services/backupIntegrity.ts';
import { setSyncPausedForRestore } from '../../../services/syncService.ts';
import { GoogleDriveBackupCard } from '../GoogleDriveBackupCard.tsx';

const sections = [
  ['general', 'بيانات المتجر', Store],
  ['notifications', 'رسائل إدارة التطبيق', Bell],
  ['sales', 'البيع والإيصالات', ShoppingCart],
  ['security', 'الأمان والدخول', Shield],
  ['peripherals', 'الأجهزة الطرفية', Printer],
  ['backup', 'النسخ والبيانات', Database],
  ['google_drive', 'النسخ الاحتياطي السحابي', Cloud],
  ['inventory_audit', 'جرد المخزون', ClipboardList],
  ['financial', 'المالية والضرائب', Package],
  ['subscription', 'الاشتراك والترخيص', Headphones],
  ['about', 'حول التطبيق', Info],
  ['appearance', 'المظهر والشاشة', Palette],
] as const;

export type SettingsSection = (typeof sections)[number][0];

interface Props {
  storeId: number;
  initialSection?: SettingsSection;
  initialOpenPasswordModal?: boolean;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
}

export const SettingsScreen: React.FC<Props> = ({
  storeId,
  initialSection,
  initialOpenPasswordModal = false,
  onNavigate,
}) => {
  const { isDarkMode, setDarkMode, theme } = useTheme();
  const [section, setSection] = useState<SettingsSection>(initialSection || 'general');
  const [notice, setNotice] = useState('');
  const [storeName, setStoreName] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [district, setDistrict] = useState('');
  const [neighborhood, setNeighborhood] = useState('');
  const [phone, setPhone] = useState('');
  const [currency, setCurrency] = useState('ر.ي');
  const [receiptWidth, setReceiptWidth] = useState<'58' | '80'>('58');
  const [receiptFooter, setReceiptFooter] = useState('شكراً لتسوقكم معنا');
  const [lowStock, setLowStock] = useState(true);
  const [showReminderEditor, setShowReminderEditor] = useState(false);
  const [reminderDraft, setReminderDraft] = useState(DEFAULT_PAYMENT_REMINDER_TEMPLATE);
  const [biometric, setBiometric] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [autoLock, setAutoLock] = useState<1 | 5 | 15 | 30 | 60>(5);
  const [showPassword, setShowPassword] = useState(initialOpenPasswordModal);
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [showQuickGuide, setShowQuickGuide] = useState(false);

  // In-app confirmation / prompt modals (replaces window.confirm / window.prompt)
  const [showBiometricPrompt, setShowBiometricPrompt] = useState(false);
  const [biometricPwd, setBiometricPwd] = useState('');
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showDeleteAccountConfirm, setShowDeleteAccountConfirm] = useState(false);

  const [printer, setPrinter] = useState('غير مربوط');
  const [barcodeSource, setBarcodeSource] = useState<'camera' | 'external'>('camera');
  const [printerAddress, setPrinterAddress] = useState('');
  const [pairedPrinters, setPairedPrinters] = useState<PairedBluetoothDevice[]>([]);
  const [printerBusy, setPrinterBusy] = useState(false);
  const [bluetoothSettingsBusy, setBluetoothSettingsBusy] = useState(false);
  const [printerPermissionDenied, setPrinterPermissionDenied] = useState(false);
  const [printerFeedback, setPrinterFeedback] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [cloudFrequency, setCloudFrequency] = useState<'manual' | 'daily' | 'weekly' | 'shift_close'>('manual');
  const [retainCount, setRetainCount] = useState('7');
  const [taxNumber, setTaxNumber] = useState('');
  const [vatEnabled, setVatEnabled] = useState(false);
  const [vatPercent, setVatPercent] = useState('15');
  const [subscriptionStart, setSubscriptionStart] = useState<number | undefined>(undefined);
  const [subscriptionEnd, setSubscriptionEnd] = useState(Date.now());
  const [notifications, setNotifications] = useState<StoreNotification[]>([]);
  const [notifSyncing, setNotifSyncing] = useState(false);
  const [notifError, setNotifError] = useState('');
  const [packages, setPackages] = useState<SubscriptionPackage[]>([]);
  const [dailySyncStatus, setDailySyncStatus] = useState<DailySyncStatusSnapshot | null>(null);
  const [dailyFiles, setDailyFiles] = useState<DailyBackupFileSummary[]>([]);
  const [confirmRestoreDate, setConfirmRestoreDate] = useState<string | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [storageUsage, setStorageUsage] = useState<StoreStorageUsageReport | null>(null);

  const restriction = db.getStoreRestriction(storeId);
  const isRestricted = restriction.restricted;

  const notify = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(''), 4200);
  };

  useEffect(() => dailyLocalSync.subscribeStatus(setDailySyncStatus), []);

  useEffect(() => {
    if (section !== 'backup') return;
    void dailyLocalSync.listDailyFiles().then(setDailyFiles).catch(() => undefined);
    void fetchCloudStorageUsage().then(setStorageUsage).catch(() => undefined);
  }, [section, dailySyncStatus?.operationCountToday]);

  useEffect(() => {
    if (initialSection) setSection(initialSection);
    if (initialOpenPasswordModal) {
      setSection('security');
      setPasswordError('');
      setShowPassword(true);
    }
  }, [initialSection, initialOpenPasswordModal]);

  const load = () => {
    const u = db.findUserById(storeId);
    if (u) {
      setStoreName(u.store_name || '');
      setPhone(u.phone || '');
      setGovernorate(u.governorate || '');
      setDistrict(u.district || '');
      setNeighborhood(u.neighborhood || '');
      setSubscriptionEnd(u.subscription_end || Date.now());
      setSubscriptionStart(u.subscription_start);
    }
    const p = db.getSharedPreferences();
    setCurrency(p.currency_symbol || 'ر.ي');
    setReceiptWidth(p.receipt_width_mm || '58');
    setReceiptFooter(p.receipt_footer || 'شكراً لتسوقكم معنا');
    setLowStock(p.low_stock_alerts_enabled !== false);
    setReminderDraft(p.custom_payment_reminder_template && p.custom_payment_reminder_template.trim() ? p.custom_payment_reminder_template : DEFAULT_PAYMENT_REMINDER_TEMPLATE);
    setBiometric(!!p.biometric_enabled);
    setMustChangePassword(!!p.must_change_password);
    setAutoLock(p.auto_lock_minutes || 5);
    setPrinter(p.thermal_printer || 'غير مربوط');
    setPrinterAddress(p.thermal_printer_address || '');
    setBarcodeSource(p.barcode_source || 'camera');
    setCloudFrequency(p.cloud_backup_frequency || 'manual');
    setRetainCount(String(p.backup_retain_count || 7));
    setTaxNumber(p.tax_registration_number || '');
    setVatEnabled(!!p.vat_enabled);
    setVatPercent(String(p.vat_percent || 15));
    setNotifications(db.getStoreNotifications(storeId));
    setPackages(db.getSubscriptionPackages().filter((pkg) => pkg.is_active === 1));
  };

  const refreshNotifications = async (explicit = false) => {
    const prefs = db.getSharedPreferences();
    setNotifError('');
    setNotifSyncing(true);
    try {
      const merged = await syncCloudStoreNotifications(storeId, prefs.cloud_store_id, { throwOnError: explicit });
      setNotifications(merged);
      if (explicit) notify('تم تحديث رسائل إدارة التطبيق');
    } catch (err) {
      setNotifError(err instanceof Error ? err.message : 'تعذر تحديث الرسائل سحابياً.');
      setNotifications(db.getStoreNotifications(storeId));
    } finally {
      setNotifSyncing(false);
    }
  };

  useEffect(() => {
    load();
    // Sync cloud notifications & subscription packages when online
    const prefs = db.getSharedPreferences();
    if (prefs.cloud_store_id) {
      void getCachedOrFetchSubscriptionPackages({ relayPrefix: NOTIFICATION_RELAY_PREFIX })
        .then((cachedPackages) => {
          const visiblePackages = cachedPackages.filter((pkg) => !isNotificationRelayPackage(pkg));
          if (visiblePackages.length) {
            setPackages(visiblePackages);
          }
        })
        .catch(() => undefined);
    }
    void refreshNotifications(false);
    return subscribeToStoreNotifications(storeId, prefs.cloud_store_id, (updatedList) => {
      setNotifications(updatedList);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  useEffect(() => {
    if (section === 'notifications') {
      void refreshNotifications(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, storeId]);

  const inventoryAudit = useMemo(
    () => computeInventoryAudit(db.getProducts(storeId), storeName || 'متجري'),
    [storeId, storeName, section],
  );

  const unreadCount = notifications.filter((n) => !n.read_at).length;

  const saveStore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isRestricted) {
      notify(restriction.message || 'الحساب مقيد — لا يمكن حفظ التعديلات حالياً');
      return;
    }
    try {
      await updateCloudStoreProfile(storeId, {
        store_name: storeName.trim(),
        governorate: governorate.trim(),
        district: district.trim(),
        neighborhood: neighborhood.trim(),
        phone: phone.trim(),
      });
      load();
      notify('تم حفظ تعديلات بيانات المتجر');
    } catch (err) {
      load();
      notify(err instanceof Error ? `تم الحفظ محلياً (مزامنة لاحقة): ${err.message}` : 'تم حفظ التعديلات محلياً');
    }
  };

  const saveSales = () => {
    if (isRestricted) {
      notify('الحساب مقيد — لا يمكن تعديل إعدادات البيع حالياً');
      return;
    }
    db.saveSharedPreferences({
      currency_symbol: currency,
      receipt_width_mm: receiptWidth,
      receipt_footer: receiptFooter,
      low_stock_alerts_enabled: lowStock,
    });
    notify('تم حفظ إعدادات البيع والإيصالات');
  };

  const toggleBiometric = async () => {
    if (isRestricted) {
      notify('الحساب مقيد — لا يمكن تعديل إعدادات البصمة حالياً');
      return;
    }
    if (biometric) {
      await clearBiometricCredentials().catch(() => undefined);
      setBiometric(false);
      db.saveSharedPreferences({ biometric_enabled: false });
      notify('تم تعطيل البصمة');
      return;
    }
    setBiometricPwd('');
    setShowBiometricPrompt(true);
  };

  const confirmEnableBiometric = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!biometricPwd) return;
    try {
      await saveBiometricCredentials(phone, biometricPwd);
      setBiometric(true);
      db.saveSharedPreferences({ biometric_enabled: true });
      setShowBiometricPrompt(false);
      setBiometricPwd('');
      notify('تم تفعيل البصمة');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'تعذر تفعيل البصمة');
    }
  };

  const openPasswordModal = () => {
    setPasswordError('');
    setCurrentPassword('');
    setPassword('');
    setConfirmPassword('');
    setShowPassword(true);
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (passwordBusy) return;
    setPasswordError('');
    if (!currentPassword) {
      setPasswordError('أدخل كلمة المرور الحالية أو المؤقتة التي منحتك إياها الإدارة.');
      return;
    }
    if (password.length < 8) {
      setPasswordError('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.');
      return;
    }
    if (password.length > 72) {
      setPasswordError('كلمة المرور الجديدة يجب ألا تتجاوز 72 حرفاً.');
      return;
    }
    if (password === currentPassword) {
      setPasswordError('كلمة المرور الجديدة يجب أن تختلف عن كلمة المرور الحالية.');
      return;
    }
    if (password !== confirmPassword) {
      setPasswordError('تأكيد كلمة المرور الجديدة غير مطابق.');
      return;
    }
    setPasswordBusy(true);
    try {
      const result = await changeMerchantPassword(storeId, currentPassword, password, confirmPassword);
      setShowPassword(false);
      setCurrentPassword('');
      setPassword('');
      setConfirmPassword('');
      setPasswordError('');
      setMustChangePassword(false);
      if (result.biometricCleared) {
        setBiometric(false);
        notify('تم تغيير كلمة المرور بنجاح — أعد تفعيل البصمة بكلمة المرور الجديدة عند الحاجة');
      } else {
        notify('تم تغيير كلمة المرور بنجاح وتأمين حسابك');
      }
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : 'تعذر تغيير كلمة المرور.');
    } finally {
      setPasswordBusy(false);
    }
  };

  const restore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isRestricted) {
      notify('الحساب مقيد — مسموح إنشاء النسخ الاحتياطية فقط');
      e.target.value = '';
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      let parsed: unknown;
      if (file.name.toLowerCase().endsWith('.json')) {
        parsed = JSON.parse(await file.text());
      } else {
        const zip = await JSZip.loadAsync(file);
        const entry = zip.file('grocery_pos_database.json');
        if (!entry) throw new Error('الملف لا يحتوي قاعدة بيانات صالحة');
        parsed = JSON.parse(await entry.async('text'));
      }
      const result = await executeSafeRestore({
        rawPayload: parsed,
        expectedStoreId: storeId,
        getCurrentState: () => db.getRawState(),
        mergeState: (snapshot, candidate) => mergeSanitizedRestoreState(snapshot, candidate),
        saveSafetySnapshot: (snapshot) => dailyLocalSync.savePreRestoreSafetySnapshot(snapshot),
        applyAtomicRestore: (nextState) => db.replaceStateAtomic(nextState),
        rollbackAtomicRestore: (prevState) => db.replaceStateAtomic(prevState),
        setWritesPaused: (paused) => db.setWritesPausedForRestore(paused),
        setSyncPaused: (paused) => setSyncPausedForRestore(paused),
      });
      load();
      notify(`تمت استعادة قاعدة البيانات بأمان (${result.counts.products} صنف · ${result.counts.sales} فاتورة) مع حفظ نسخة أمان قبل الاستعادة`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'تعذرت قراءة ملف النسخة الاحتياطية');
    } finally {
      e.target.value = '';
    }
  };

  const handleRestoreDailyFile = async (dateKey: string) => {
    if (isRestricted || restoreBusy) return;
    setRestoreBusy(true);
    try {
      const result = await dailyLocalSync.restoreFromDailyFile(
        dateKey,
        db.getRawState(),
        (nextState) => db.replaceStateAtomic(nextState),
        {
          expectedStoreId: storeId,
          getCurrentState: () => db.getRawState(),
          setWritesPaused: (paused) => db.setWritesPausedForRestore(paused),
          setSyncPaused: (paused) => setSyncPausedForRestore(paused),
        },
      );
      setConfirmRestoreDate(null);
      load();
      notify(`تمت استعادة نسخة ${result.restoredDate}.json (${result.counts.products} صنف · ${result.counts.sales} فاتورة) بأمان`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'تعذرت استعادة الملف اليومي');
    } finally {
      setRestoreBusy(false);
    }
  };

  const pairPrinter = async () => {
    setPrinterBusy(true);
    setPrinterPermissionDenied(false);
    setPrinterFeedback(null);
    try {
      const outcome = await searchPairedPrintersAction();
      setPairedPrinters(outcome.devices);
      setPrinterPermissionDenied(Boolean(outcome.permissionDenied));
      setPrinterFeedback({ type: outcome.tone, text: outcome.message });
      notify(outcome.message);
    } catch (e) {
      const msg = translateBluetoothError(e);
      setPrinterFeedback({ type: 'error', text: msg });
      notify(msg);
    } finally {
      setPrinterBusy(false);
    }
  };

  const showBluetoothSettings = async () => {
    setBluetoothSettingsBusy(true);
    setPrinterFeedback(null);
    try {
      const outcome = await openBluetoothSettingsAction();
      setPrinterFeedback({ type: outcome.tone, text: outcome.message });
      notify(outcome.message);
    } catch (e) {
      const msg = translateBluetoothError(e);
      setPrinterFeedback({ type: 'error', text: msg });
      notify(msg);
    } finally {
      setBluetoothSettingsBusy(false);
    }
  };

  const connectPrinter = async (device: PairedBluetoothDevice) => {
    setPrinterBusy(true);
    setPrinterFeedback(null);
    try {
      const result = await connectBluetoothPrinterAction(device);
      setPrinter(result.device.name);
      setPrinterAddress(result.device.address);
      db.saveSharedPreferences({ thermal_printer: result.device.name, thermal_printer_address: result.device.address });
      setPrinterFeedback({ type: 'success', text: result.message });
      notify(result.message);
    } catch (e) {
      const msg = translateBluetoothError(e);
      setPrinterFeedback({ type: 'error', text: msg });
      notify(msg);
    } finally {
      setPrinterBusy(false);
    }
  };

  const unbindPrinter = async () => {
    setPrinterBusy(true);
    try {
      await disconnectBluetoothPrinter().catch(() => undefined);
      setPrinter('غير مربوط');
      setPrinterAddress('');
      db.saveSharedPreferences({ thermal_printer: 'غير مربوط', thermal_printer_address: '' });
      const msg = 'تم فصل الطابعة الحرارية الحالية.';
      setPrinterFeedback({ type: 'info', text: msg });
      notify(msg);
    } finally {
      setPrinterBusy(false);
    }
  };

  const discoverPrinters = async () => {
    setPrinterBusy(true);
    setPrinterPermissionDenied(false);
    setPrinterFeedback(null);
    try {
      const outcome = await discoverNearbyPrintersAction();
      setPairedPrinters(outcome.devices);
      setPrinterPermissionDenied(Boolean(outcome.permissionDenied));
      setPrinterFeedback({ type: outcome.tone, text: outcome.message });
      notify(outcome.message);
    } catch (e) {
      const msg = translateBluetoothError(e);
      setPrinterFeedback({ type: 'error', text: msg });
      notify(msg);
    } finally {
      setPrinterBusy(false);
    }
  };

  const runTestPrint = async () => {
    setPrinterBusy(true);
    setPrinterFeedback(null);
    try {
      const res = await testPrintBluetoothPrinterAction(printerAddress);
      setPrinterFeedback({ type: res.ok ? 'success' : 'error', text: res.message });
      notify(res.message);
    } catch (e) {
      const msg = translateBluetoothError(e);
      setPrinterFeedback({ type: 'error', text: msg });
      notify(msg);
    } finally {
      setPrinterBusy(false);
    }
  };

  const handleConfirmDeleteAccountAndLogout = async () => {
    if (isRestricted) {
      notify('الحساب مقيد حالياً — بيانات المتجر محفوظة ولا يمكن حذفها.');
      setShowDeleteAccountConfirm(false);
      return;
    }
    await clearBiometricCredentials().catch(() => undefined);
    await signOutMerchantSession().catch(() => undefined);
    db.deleteLocalAccountAndLogout(storeId);
    setShowDeleteAccountConfirm(false);
    onNavigate('login');
  };

  const handleShareApp = async () => {
    if (isRestricted) {
      notify('الحساب مقيد — المشاركة غير متاحة حالياً');
      return;
    }
    try {
      const outcome = await shareTextEverywhere('مشاركة تطبيق بقالتي برو', buildAppShareMessage());
      notify(
        outcome === 'shared'
          ? 'تم فتح مشاركة بقالتي برو بدون إنترنت'
          : 'تم نسخ رابط ورسالة تحميل بقالتي برو بدون إنترنت',
      );
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) {
        notify('تم تجهيز رابط تحميل بقالتي برو للمشاركة');
      }
    }
  };

  const card = `rounded-2xl border p-4 sm:p-5 space-y-4 shadow-xs ${theme.cardBg} ${theme.borderColor}`;
  const label = `block text-[13px] font-bold leading-snug ${theme.textPrimary}`;
  const input = `mt-1.5 w-full min-h-[46px] rounded-xl border px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600/40 focus:border-emerald-600 transition ${theme.inputBg} ${theme.borderColor}`;
  const switchRow = (title: string, subtitle: string, value: boolean, on: () => void, disabled = false) => (
    <div className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 min-h-[58px] ${theme.secondaryBox} ${theme.borderColor}`}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-bold leading-snug">{title}</p>
        <p className={`mt-0.5 text-[11px] leading-relaxed ${theme.textSecondary}`}>{subtitle}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={title}
        disabled={disabled}
        onClick={on}
        className={`relative h-8 w-14 shrink-0 rounded-full transition-colors disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-emerald-600/40 ${value ? 'bg-emerald-700' : 'bg-gray-400 dark:bg-slate-600'}`}
      >
        <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow-sm transition-all ${value ? 'right-1' : 'left-1'}`} />
      </button>
    </div>
  );

  const subStatus = getSubscriptionStatus(subscriptionEnd);

  return (
    <div className={`flex-1 flex flex-col overflow-hidden ${theme.screenBg}`}>
      <header className="flex items-center justify-between gap-2 bg-[#0B3D2E] px-3 py-3 text-white border-b border-[#C9A961]/30 shadow-sm shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            aria-label="رجوع"
            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl bg-white/10 hover:bg-white/20 active:scale-95 transition shrink-0"
          >
            <ArrowRight className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-[15px] font-extrabold leading-tight truncate">الإعدادات والمظهر والنسخ الاحتياطي</h1>
            <p className="mt-0.5 text-[11px] text-emerald-100/90 leading-tight truncate">
              {isRestricted
                ? restriction.reason === 'expired'
                  ? 'حالة المتجر: منتهي الاشتراك (النسخ الاحتياطي والتقارير فقط)'
                  : 'حالة المتجر: موقوف (النسخ الاحتياطي والتقارير فقط)'
                : 'حالة المتجر: نشط ومتاح للعمل'}
            </p>
          </div>
        </div>
        <span
          className={`rounded-full border px-2 py-1 text-[10px] font-bold ${
            isRestricted ? 'border-red-300 bg-red-800/80 text-white' : 'border-emerald-300/50 bg-white/10'
          }`}
        >
          {isRestricted ? (restriction.reason === 'expired' ? 'منتهي' : 'موقوف') : 'نشط'}
        </span>
      </header>

      {isRestricted && (
        <div className="bg-[#8B2E2E] text-white px-3 py-2 text-[11px] font-bold flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{restriction.message}</span>
        </div>
      )}

      {notice && (
        <div role="status" className="flex items-center justify-center gap-1.5 bg-emerald-700 px-3 py-2 text-xs font-bold text-white">
          <CheckCircle2 className="h-4 w-4" />
          {notice}
        </div>
      )}

      <div className="flex flex-col md:flex-row min-h-0 flex-1">
        {/* Mobile-first full-width horizontal quick-jump tabs */}
        <nav
          aria-label="أقسام الإعدادات"
          className={`md:hidden shrink-0 border-b px-2.5 py-2 overflow-x-auto ${theme.cardBg} ${theme.borderColor}`}
        >
          <div className="flex items-center gap-1.5 w-max">
            {sections.map(([id, title, Icon]) => {
              const active = section === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSection(id)}
                  aria-current={active ? 'page' : undefined}
                  className={`min-h-[42px] shrink-0 flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold border whitespace-nowrap transition active:scale-[0.98] ${
                    active
                      ? 'bg-[#0B3D2E] text-white border-[#C9A961] shadow-xs'
                      : isDarkMode
                        ? 'bg-[#121B17] text-gray-200 border-emerald-900/70 hover:bg-emerald-950/60'
                        : 'bg-gray-50 text-gray-800 border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#C9A961]' : 'text-emerald-600 dark:text-emerald-400'}`} />
                  <span>{title}</span>
                  {id === 'notifications' && unreadCount > 0 && (
                    <span className="rounded-full bg-red-600 text-white text-[10px] px-1.5 py-0.5 font-mono leading-none">
                      {unreadCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Tablet/Desktop vertical sidebar */}
        <aside className={`hidden md:block w-56 shrink-0 overflow-y-auto border-l p-2.5 ${theme.cardBg} ${theme.borderColor}`}>
          {sections.map(([id, title, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              aria-current={section === id ? 'page' : undefined}
              className={`mb-1 flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-right text-xs font-bold transition ${
                section === id
                  ? 'bg-[#0B3D2E] text-white border border-[#C9A961]/70 shadow-xs'
                  : 'hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Icon className={`h-4 w-4 shrink-0 ${section === id ? 'text-[#C9A961]' : ''}`} />
                <span className="leading-snug text-right">{title}</span>
              </span>
              {id === 'notifications' && unreadCount > 0 && (
                <span className="shrink-0 rounded-full bg-red-600 text-white text-[10px] px-1.5 py-0.5 font-mono leading-none">
                  {unreadCount}
                </span>
              )}
            </button>
          ))}
        </aside>

        <main className="flex-1 overflow-y-auto p-3.5 sm:p-5 space-y-4 pb-8 max-w-2xl w-full mx-auto">
          <div className={`rounded-2xl border border-[#C9A961]/45 p-3 flex flex-wrap items-center justify-between gap-2 ${isDarkMode ? 'bg-[#12241d]' : 'bg-emerald-50/60'}`}>
            <div className="flex items-center gap-2 min-w-0">
              <Mic className="h-4 w-4 shrink-0 text-[#C9A961]" />
              <div className="min-w-0">
                <p className="text-xs font-extrabold truncate">دفتر التسجيلات الصوتية الذكي</p>
                <p className={`text-[10px] ${theme.textMuted}`}>محلي بدون إنترنت • مراجعة يدوية إلزامية</p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onNavigate('voiceLedger', { initialPanel: 'models' })}
                className="rounded-xl border border-[#C9A961]/60 bg-white/80 dark:bg-slate-900/60 px-2.5 py-1.5 text-[11px] font-bold flex items-center gap-1"
              >
                <Cpu className="h-3.5 w-3.5 text-[#C9A961]" />
                <span>النماذج</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('voiceLedger', { initialPanel: 'settings' })}
                className="rounded-xl bg-[#0B3D2E] text-white px-2.5 py-1.5 text-[11px] font-bold"
              >
                إعدادات الصوت
              </button>
            </div>
          </div>

          {section === 'general' && (
            <div className={card}>
              <h2 className="text-sm font-bold">بيانات المتجر</h2>
              <form onSubmit={(e) => void saveStore(e)} className="grid gap-3 sm:grid-cols-2">
                <label className={label}>
                  اسم البقالة / المتجر
                  <input value={storeName} onChange={(e) => setStoreName(e.target.value)} required className={input} disabled={isRestricted} />
                </label>
                <label className={label}>
                  رقم هاتف المتجر
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" className={input} disabled={isRestricted} />
                </label>
                <label className={label}>
                  المحافظة
                  <input value={governorate} onChange={(e) => setGovernorate(e.target.value)} className={input} disabled={isRestricted} />
                </label>
                <label className={label}>
                  المديرية
                  <input value={district} onChange={(e) => setDistrict(e.target.value)} className={input} disabled={isRestricted} />
                </label>
                <label className={`${label} sm:col-span-2`}>
                  الحارة / الشارع
                  <input value={neighborhood} onChange={(e) => setNeighborhood(e.target.value)} className={input} disabled={isRestricted} />
                </label>
                <button
                  type="submit"
                  disabled={isRestricted}
                  className="sm:col-span-2 min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] py-3 text-sm font-bold text-white shadow-xs transition disabled:opacity-40"
                >
                  حفظ التعديلات
                </button>
              </form>
            </div>
          )}

          {section === 'notifications' && (
            <div className={card}>
              <div className="flex flex-col gap-2">
                <h2 className="text-sm font-bold leading-snug">رسائل إدارة التطبيق والإشعارات</h2>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={notifSyncing}
                    onClick={() => void refreshNotifications(true)}
                    className="whitespace-nowrap rounded-lg border border-emerald-600/40 bg-emerald-50/70 dark:bg-emerald-950/30 px-2.5 py-1.5 text-[11px] font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3 h-3 shrink-0 ${notifSyncing ? 'animate-spin' : ''}`} />
                    <span>تحديث الرسائل</span>
                  </button>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        void markAllCloudNotificationsRead(storeId, notifications).then((updated) => {
                          setNotifications(updated);
                        });
                      }}
                      className="whitespace-nowrap text-[11px] font-bold text-emerald-700 underline"
                    >
                      تحديد الكل كمقروء
                    </button>
                  )}
                </div>
              </div>
              {notifError && (
                <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-2.5 text-[11px] font-semibold text-red-800">
                  {notifError}
                </p>
              )}
              {notifications.length === 0 ? (
                <p className={`text-xs py-6 text-center ${theme.textMuted}`}>لا توجد رسائل أو إشعارات من إدارة التطبيق حالياً.</p>
              ) : (
                <div className="space-y-2">
                  {notifications.map((n) => (
                    <div
                      key={n.id}
                      onClick={() => {
                        void markCloudNotificationRead(storeId, n).then(() => {
                          setNotifications(db.getStoreNotifications(storeId));
                        });
                      }}
                      className={`rounded-xl border p-3 cursor-pointer space-y-1 ${
                        n.read_at ? theme.secondaryBox : 'border-[#C9A961] bg-amber-50/70 dark:bg-amber-950/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-xs">{n.title}</strong>
                        {!n.read_at && <span className="text-[9px] bg-red-600 text-white px-1.5 py-0.5 rounded-full font-bold">جديد</span>}
                      </div>
                      <p className={`text-xs leading-relaxed ${theme.textPrimary}`}>{n.message}</p>
                      <p className={`text-[10px] font-mono ${theme.textMuted}`}>
                        {n.sender ? `${n.sender} · ` : ''}
                        {n.created_at.replace('T', ' ').slice(0, 16)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {section === 'appearance' && (
            <div className={card}>
              <h2 className="text-sm font-bold">المظهر والشاشة</h2>
              <div className="grid grid-cols-2 gap-3">
                <button
                  disabled={isRestricted}
                  onClick={() => setDarkMode(false)}
                  className={`rounded-xl border p-5 text-xs font-bold disabled:opacity-40 ${!isDarkMode ? 'bg-emerald-700 text-white' : ''}`}
                >
                  <Sun className="mx-auto mb-2 h-5 w-5" />
                  الوضع الفاتح
                </button>
                <button
                  disabled={isRestricted}
                  onClick={() => setDarkMode(true)}
                  className={`rounded-xl border p-5 text-xs font-bold disabled:opacity-40 ${isDarkMode ? 'bg-emerald-700 text-white' : ''}`}
                >
                  <Moon className="mx-auto mb-2 h-5 w-5" />
                  الوضع الداكن
                </button>
              </div>
            </div>
          )}

          {section === 'sales' && (
            <div className={card}>
              <h2 className="text-sm font-bold">إعدادات البيع والإيصالات</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className={label}>
                  رمز العملة
                  <select value={currency} onChange={(e) => setCurrency(e.target.value)} className={input} disabled={isRestricted}>
                    <option>ر.ي</option>
                    <option>ر.س</option>
                    <option>$</option>
                    <option>ر.ع</option>
                  </select>
                </label>
                <label className={label}>
                  عرض الإيصال الحراري
                  <select value={receiptWidth} onChange={(e) => setReceiptWidth(e.target.value as '58' | '80')} className={input} disabled={isRestricted}>
                    <option value="58">58 مم</option>
                    <option value="80">80 مم</option>
                  </select>
                </label>
                <label className={`${label} sm:col-span-2`}>
                  عبارة أسفل الفاتورة
                  <textarea value={receiptFooter} onChange={(e) => setReceiptFooter(e.target.value)} maxLength={120} rows={3} className={input} disabled={isRestricted} />
                </label>
              </div>
              {switchRow('إظهار تنبيهات انخفاض المخزون', 'تنبيه عند اقتراب نفاد المنتجات', lowStock, () => setLowStock((v) => !v), isRestricted)}
              <button disabled={isRestricted} onClick={saveSales} className="w-full min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] py-3 text-sm font-bold text-white shadow-xs transition disabled:opacity-40">
                حفظ إعدادات البيع والإيصالات
              </button>
              <div className="border-t pt-3 space-y-2 border-black/10 dark:border-white/10">
                <p className={`text-xs ${theme.textSecondary}`}>
                  يمكنك تخصيص نص رسالة تذكير الديون التي تُرسل للعملاء من شاشة العملاء والديون.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    const current = db.getSharedPreferences().custom_payment_reminder_template;
                    setReminderDraft(current && current.trim() ? current : DEFAULT_PAYMENT_REMINDER_TEMPLATE);
                    setShowReminderEditor(true);
                  }}
                  className="w-full min-h-[48px] rounded-xl border border-emerald-700/40 dark:border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/40 hover:bg-emerald-100/80 dark:hover:bg-emerald-900/50 py-2.5 px-3 text-sm font-bold text-emerald-900 dark:text-emerald-100 flex items-center justify-center gap-2 transition"
                >
                  <MessageSquare className="h-4 w-4 shrink-0" />
                  <span>تعديل رسالة تذكير الديون</span>
                </button>
              </div>
            </div>
          )}

          {section === 'security' && (
            <div className={card}>
              <h2 className="text-sm font-bold">الأمان وحماية الدخول</h2>
              {mustChangePassword && (
                <div role="alert" className="rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/50 p-3 text-xs text-amber-950 dark:text-amber-100 space-y-1">
                  <p className="font-bold">تم تعيين كلمة مرور مؤقتة لحسابك من الإدارة</p>
                  <p className="text-[11px] leading-relaxed">يُنصح بتغيير كلمة المرور المؤقتة الآن إلى كلمة مرور خاصة بك لا تقل عن 8 أحرف لضمان أمان حسابك.</p>
                </div>
              )}
              <button
                type="button"
                onClick={openPasswordModal}
                className="w-full min-h-[48px] rounded-xl border border-[#C9A961]/60 px-3.5 py-3 text-right text-[13px] font-bold flex items-center justify-between gap-2 hover:bg-amber-50/40 dark:hover:bg-amber-950/20 transition"
              >
                <span>تغيير كلمة المرور</span>
                {mustChangePassword && <span className="rounded-full bg-amber-600 px-2 py-0.5 text-[10px] text-white">موصى به الآن</span>}
              </button>
              {switchRow('تفعيل البصمة (Biometric)', 'حماية الدخول والتأكيدات الحساسة', biometric, toggleBiometric, isRestricted)}
              <label className={label}>
                القفل التلقائي
                <select
                  disabled={isRestricted}
                  value={autoLock}
                  onChange={(e) => {
                    const v = Number(e.target.value) as 1 | 5 | 15 | 30 | 60;
                    setAutoLock(v);
                    db.saveSharedPreferences({ auto_lock_minutes: v });
                  }}
                  className={input}
                >
                  <option value={1}>بعد دقيقة واحدة</option>
                  <option value={5}>بعد 5 دقائق</option>
                  <option value={15}>بعد 15 دقيقة</option>
                  <option value={30}>بعد 30 دقيقة</option>
                  <option value={60}>بعد ساعة</option>
                </select>
              </label>
            </div>
          )}

          {section === 'peripherals' && (
            <div className={card}>
              <h2 className="text-sm font-bold">الأجهزة الطرفية</h2>
              <div className="rounded-xl border p-3 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold">ربط الطابعة الحرارية</p>
                    <p className="mt-1 text-[10px] text-gray-500">
                      الطابعة الحالية: {printer}
                      {printerAddress ? ` • ${printerAddress}` : ''}
                    </p>
                  </div>
                  {printerAddress && (
                    <button
                      type="button"
                      disabled={printerBusy || isRestricted}
                      onClick={() => void unbindPrinter()}
                      className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[10px] font-bold text-red-700 hover:bg-red-100 disabled:opacity-40"
                    >
                      فصل الطابعة
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={bluetoothSettingsBusy}
                  onClick={() => void showBluetoothSettings()}
                  className="w-full min-h-[46px] rounded-xl border py-2.5 px-3.5 text-[13px] font-bold flex items-center justify-center gap-2 hover:bg-gray-50 dark:hover:bg-white/5 disabled:opacity-40 transition"
                >
                  <Bluetooth className="h-4 w-4 text-blue-600 shrink-0" />
                  <span>{bluetoothSettingsBusy ? 'جارٍ فتح الإعدادات…' : 'فتح إعدادات اقتران Bluetooth'}</span>
                </button>

                <button
                  type="button"
                  disabled={printerBusy}
                  onClick={() => void pairPrinter()}
                  className="w-full min-h-[46px] rounded-xl bg-emerald-700 hover:bg-emerald-800 py-2.5 px-3.5 text-[13px] font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50 transition"
                >
                  <Search className="h-4 w-4 shrink-0" />
                  <span>{printerBusy ? 'جارٍ البحث…' : 'البحث عن الطابعات المقترنة'}</span>
                </button>

                <button
                  type="button"
                  disabled={printerBusy}
                  onClick={() => void discoverPrinters()}
                  className="w-full min-h-[46px] rounded-xl border border-emerald-600/60 py-2.5 px-3.5 text-[13px] font-bold text-emerald-800 dark:text-emerald-200 flex items-center justify-center gap-2 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/30 disabled:opacity-50 transition"
                >
                  <Bluetooth className="h-4 w-4 shrink-0" />
                  <span>{printerBusy ? 'جارٍ المسح…' : 'البحث عن طابعات قريبة'}</span>
                </button>

                {printerAddress && (
                  <button
                    type="button"
                    disabled={printerBusy}
                    onClick={() => void runTestPrint()}
                    className="w-full min-h-[46px] rounded-xl bg-[#0B3D2E] hover:bg-[#093125] border border-[#C9A961]/70 py-2.5 px-3.5 text-[13px] font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50 transition"
                  >
                    <Printer className="h-4 w-4 text-[#C9A961] shrink-0" />
                    <span>{printerBusy ? 'جارٍ الطباعة…' : 'اختبار الطباعة الآن'}</span>
                  </button>
                )}

                {printerFeedback && (
                  <div
                    role={printerFeedback.type === 'error' ? 'alert' : 'status'}
                    className={`rounded-xl border p-2.5 text-[11px] font-semibold leading-5 ${
                      printerFeedback.type === 'error'
                        ? 'border-red-200 bg-red-50 text-red-800'
                        : printerFeedback.type === 'success'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : 'border-amber-200 bg-amber-50 text-amber-900'
                    }`}
                  >
                    <p>{printerFeedback.text}</p>
                    {printerPermissionDenied && (
                      <button
                        type="button"
                        onClick={() => void openBluetoothAppSettings().catch(() => undefined)}
                        className="mt-2 rounded-lg bg-red-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-red-800"
                      >
                        فتح إعدادات أذونات التطبيق
                      </button>
                    )}
                  </div>
                )}

                {pairedPrinters.map((device) => (
                  <button
                    type="button"
                    key={device.address}
                    disabled={printerBusy || isRestricted}
                    onClick={() => void connectPrinter(device)}
                    className={`w-full rounded-xl border p-2.5 text-right text-xs flex items-center justify-between gap-2 ${
                      printerAddress === device.address ? 'border-emerald-600 bg-emerald-50 text-emerald-950' : 'border-gray-300'
                    }`}
                  >
                    <div>
                      <span className="font-bold block">{device.name}</span>
                      <span className="block text-[10px] text-gray-500" dir="ltr">
                        {device.address}
                      </span>
                    </div>
                    {printerAddress === device.address && (
                      <span className="rounded-full bg-emerald-700 px-2 py-0.5 text-[10px] font-bold text-white shrink-0">
                        متصل
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <label className={label}>
                إعدادات ماسح الباركود
                <select
                  disabled={isRestricted}
                  value={barcodeSource}
                  onChange={(e) => {
                    const v = e.target.value as 'camera' | 'external';
                    setBarcodeSource(v);
                    db.saveSharedPreferences({ barcode_source: v });
                  }}
                  className={input}
                >
                  <option value="camera">كاميرا الهاتف (مستمر تلقائي)</option>
                  <option value="external">ماسح خارجي</option>
                </select>
              </label>
            </div>
          )}

          {section === 'backup' && (
            <div className={card}>
              <div
                data-testid="daily-local-sync-card"
                className={`rounded-xl border p-3 space-y-2.5 ${
                  isDarkMode
                    ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-100'
                    : 'border-emerald-200 bg-emerald-50/70 text-[#0B3D2E]'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <Database className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold leading-snug">المزامنة المحلية اليومية التلقائية</p>
                      <p className="text-[11px] opacity-80 leading-relaxed mt-0.5">
                        تعمل تلقائياً فور كل عملية وتدور الملف عند 12:00 ليلاً
                      </p>
                    </div>
                  </div>
                  <span className="rounded-lg bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white shrink-0">
                    {dailySyncStatus?.activeFileStatus === 'open' ? 'نشط اليوم' : 'جاهز'}
                  </span>
                </div>

                {dailySyncStatus && (
                  <div className="grid grid-cols-1 gap-1.5 text-[11px]">
                    <div className="rounded-lg bg-white/75 dark:bg-slate-900/50 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                      <span className="opacity-70">المجلد الرئيسي</span>
                      <strong className="font-bold">{dailySyncStatus.folderName}</strong>
                    </div>
                    <div className="rounded-lg bg-white/75 dark:bg-slate-900/50 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                      <span className="opacity-70">ملف اليوم المفتوح</span>
                      <strong dir="ltr" className="font-bold break-all">{dailySyncStatus.activeFileName}</strong>
                    </div>
                    <div className="rounded-lg bg-white/75 dark:bg-slate-900/50 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                      <span className="opacity-70">العمليات المزامنة اليوم</span>
                      <strong className="font-bold">{dailySyncStatus.operationCountToday} عملية</strong>
                    </div>
                    <div className="rounded-lg bg-white/75 dark:bg-slate-900/50 px-2.5 py-1.5 flex flex-col gap-0.5">
                      <span className="opacity-70">مسار الحفظ</span>
                      <strong className="font-bold break-words">{dailySyncStatus.storageLocationLabel}</strong>
                    </div>
                  </div>
                )}

                {dailySyncStatus?.lastClosedFile && (
                  <p className="text-[11px] opacity-85">
                    آخر ملف يوم سابق مغلق ومثبّت: <span dir="ltr" className="font-bold">{dailySyncStatus.lastClosedFile}</span>
                  </p>
                )}

                {dailySyncStatus && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className="text-[10px] opacity-75">
                      آخر تحديث:{' '}
                      {dailySyncStatus.lastSyncedAt
                        ? new Date(dailySyncStatus.lastSyncedAt).toLocaleTimeString('ar-YE')
                        : 'الآن'}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const doc = await dailyLocalSync.readDailyFile(dailySyncStatus.activeDate);
                        if (!doc) {
                          notify('تعذر قراءة ملف اليوم المحلي');
                          return;
                        }
                        if (downloadDailySyncFileOffline(doc)) {
                          notify(`تم تنزيل ملف المزامنة اليومي: ${doc.fileName}`);
                        }
                      }}
                      className="rounded-lg border border-emerald-600/40 bg-white/85 dark:bg-slate-900/70 px-2.5 py-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 whitespace-nowrap"
                    >
                      تصدير ملف اليوم
                    </button>
                  </div>
                )}
                {dailyFiles.length > 0 && (
                  <div className="pt-2 border-t border-emerald-500/20 space-y-1.5">
                    <p className="text-[11px] font-bold">النسخ اليومية المحفوظة ({dailyFiles.length})</p>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {dailyFiles.map((file) => (
                        <div
                          key={file.fileName}
                          className="rounded-xl bg-white/80 dark:bg-slate-900/60 border border-emerald-500/20 p-2 text-[11px] space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <strong dir="ltr" className="font-mono text-[11px]">{file.fileName}</strong>
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${file.status === 'closed' ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'}`}>
                              {file.status === 'closed' ? 'مغلق' : 'مفتوح'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] opacity-80">
                            <span>{(file.sizeBytes / 1024).toFixed(1)} KB · {file.operationCount} عملية</span>
                            <span>{new Date(file.lastSyncedAt).toLocaleTimeString('ar-YE')}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="text-[10px] opacity-75">
                              {file.productsCount} صنف · {file.customersCount} عميل · {file.salesCount} فاتورة
                            </span>
                            {confirmRestoreDate === file.date ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={restoreBusy || isRestricted}
                                  onClick={() => void handleRestoreDailyFile(file.date)}
                                  className="rounded-lg bg-emerald-700 px-2 py-1 text-[10px] font-bold text-white disabled:opacity-40"
                                >
                                  {restoreBusy ? 'جارٍ...' : 'تأكيد'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreDate(null)}
                                  className="rounded-lg border px-2 py-1 text-[10px] font-bold"
                                >
                                  إلغاء
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isRestricted}
                                onClick={() => setConfirmRestoreDate(file.date)}
                                className="rounded-lg border border-emerald-600/40 px-2 py-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 disabled:opacity-40"
                              >
                                استعادة
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {storageUsage && (
                <div className={`rounded-xl border p-3 space-y-1.5 text-[11px] ${
                  storageUsage.level === 'critical'
                    ? 'border-red-400 bg-red-50 text-red-900 dark:bg-red-950/30 dark:text-red-200'
                    : storageUsage.level === 'high' || storageUsage.level === 'warning'
                      ? 'border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200'
                      : 'border-emerald-300/60 bg-emerald-50/40 dark:bg-emerald-950/20'
                }`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">استهلاك التخزين (مرجع 1GB)</span>
                    <strong dir="ltr" className="font-mono">
                      {(storageUsage.totalBytes / 1024).toFixed(1)} KB ({storageUsage.usagePercent}%)
                    </strong>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                    <div
                      className={`h-full rounded-full transition-all ${
                        storageUsage.level === 'critical'
                          ? 'bg-red-600'
                          : storageUsage.level === 'high' || storageUsage.level === 'warning'
                            ? 'bg-amber-500'
                            : 'bg-emerald-600'
                      }`}
                      style={{ width: `${Math.max(2, Math.min(100, storageUsage.usagePercent))}%` }}
                    />
                  </div>
                  <p className="text-[10px] opacity-80">
                    {storageUsage.source === 'supabase_rpc' ? 'قياس سحابي مباشر من Supabase' : 'تقدير محلي لبيانات المتجر'} · {storageUsage.syncRows} سجل
                  </p>
                  {storageUsage.warningAr && <p className="text-[10px] font-bold">{storageUsage.warningAr}</p>}
                </div>
              )}

              <h2 className="text-sm font-bold pt-1">النسخ الاحتياطي وقاعدة البيانات</h2>
              <div className="grid gap-2 sm:grid-cols-3">
                <button
                  onClick={async () => {
                    try {
                      notify(await createLocalBackup(storeId));
                    } catch (e) {
                      notify(e instanceof Error ? e.message : 'تعذر حفظ النسخة');
                    }
                  }}
                  className="rounded-xl border border-emerald-600 bg-emerald-50/40 p-3 text-xs font-bold"
                >
                  <Download className="mx-auto mb-2 h-5 w-5 text-emerald-700" />
                  حفظ نسخة على الهاتف
                </button>

                <label className={`rounded-xl border p-3 text-center text-xs font-bold ${isRestricted ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}>
                  <Upload className="mx-auto mb-2 h-5 w-5" />
                  استرجاع من ملف
                  <input type="file" accept=".zip,.json" onChange={restore} className="hidden" disabled={isRestricted} />
                </label>

                <button
                  disabled={isRestricted}
                  onClick={async () => {
                    try {
                      await shareBackupEverywhere(storeId);
                      notify('تم فتح مشاركة النسخة');
                    } catch (e) {
                      notify(e instanceof Error ? e.message : 'تعذرت المشاركة');
                    }
                  }}
                  className="rounded-xl border p-3 text-xs font-bold disabled:opacity-40"
                >
                  <Send className="mx-auto mb-2 h-5 w-5" />
                  مشاركة نسخة احتياطية
                </button>
              </div>

              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs leading-relaxed">
                <p className="font-bold text-emerald-800 dark:text-emerald-200">
                  تعمل بيانات المتجر محلياً بالكامل (Local-First)
                </p>
                <p className="mt-1 opacity-80">
                  تُحفظ المنتجات والمبيعات والعملاء والديون والمصروفات في SQLite على الجهاز فقط، بينما يتم النسخ الاحتياطي والاستعادة الكاملة عبر <b>Google Drive</b> بالأسفل.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSection('inventory_audit')}
                className="w-full rounded-xl border border-[#C9A961] bg-amber-50/70 py-2.5 text-xs font-bold text-[#0B3D2E] flex items-center justify-center gap-1.5"
              >
                <ClipboardList className="w-4 h-4 text-[#C9A961]" />
                <span>جرد المخزون الشامل</span>
              </button>

              <label className={label}>
                تكرار النسخ السحابي التلقائي
                <select
                  disabled={isRestricted}
                  value={cloudFrequency}
                  onChange={(e) => {
                    const v = e.target.value as typeof cloudFrequency;
                    setCloudFrequency(v);
                    db.saveSharedPreferences({ cloud_backup_frequency: v });
                  }}
                  className={input}
                >
                  <option value="manual">متوقف (يدوي فقط)</option>
                  <option value="daily">يومياً تلقائياً</option>
                  <option value="weekly">أسبوعياً</option>
                  <option value="shift_close">بعد كل إغلاق وردية</option>
                </select>
              </label>

              <label className={label}>
                عدد النسخ المحلية للاحتفاظ بها
                <input
                  disabled={isRestricted}
                  type="number"
                  min="1"
                  max="3650"
                  value={retainCount}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setRetainCount(raw);
                    const parsed = Number.parseInt(raw, 10);
                    if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 1) {
                      db.saveSharedPreferences({ backup_retain_count: Math.min(3650, parsed) });
                    }
                  }}
                  onBlur={() => {
                    const parsed = Number.parseInt(retainCount, 10);
                    const safe = Number.isFinite(parsed) && parsed >= 1 ? Math.min(3650, parsed) : (db.getSharedPreferences().backup_retain_count || 7);
                    setRetainCount(String(safe));
                    db.saveSharedPreferences({ backup_retain_count: safe });
                  }}
                  className={input}
                />
              </label>

              <button
                type="button"
                disabled={isRestricted}
                onClick={() => setShowClearConfirm(true)}
                className="w-full min-h-[48px] rounded-xl border border-red-300 bg-red-50 hover:bg-red-100 py-3 text-sm font-bold text-red-700 transition disabled:opacity-40"
              >
                مسح بيانات المتجر من هذا الجهاز
              </button>

              <button
                type="button"
                disabled={isRestricted}
                onClick={() => setShowDeleteAccountConfirm(true)}
                className="w-full min-h-[48px] rounded-xl bg-[#8B2E2E] hover:bg-[#732323] py-3 text-sm font-bold text-white flex items-center justify-center gap-2 transition disabled:opacity-40"
              >
                <LogOut className="w-4 h-4" />
                <span>تسجيل الخروج وحذف حسابي</span>
              </button>
            </div>
          )}

          {section === 'google_drive' && (
            <GoogleDriveBackupCard
              cardClass={card}
              subTextClass={theme.textSecondary}
              isRestricted={isRestricted}
              onNotify={notify}
              onRestored={() => {
                load();
                const restoredPrefs = db.getSharedPreferences();
                if (typeof restoredPrefs.dark_mode === 'boolean') {
                  setDarkMode(restoredPrefs.dark_mode);
                }
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('bagalati:store-restored', {
                    detail: { storeId: restoredPrefs.store_id },
                  }));
                }
              }}
            />
          )}

          {section === 'inventory_audit' && (
            <div className={card}>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold">جرد المخزون الشامل</h2>
                <button
                  type="button"
                  disabled={isRestricted}
                  onClick={() => {
                    void shareTextEverywhere(`جرد المخزون - ${storeName}`, inventoryAudit.formattedText).then((outcome) =>
                      notify(
                        outcome === 'shared'
                          ? 'تمت مشاركة تقرير الجرد بدون إنترنت'
                          : outcome === 'downloaded'
                            ? 'تم حفظ تقرير الجرد كملف نصي بدون إنترنت'
                            : 'تم نسخ تقرير الجرد للمشاركة بدون إنترنت',
                      ),
                    );
                  }}
                  className="rounded-xl bg-[#0B3D2E] text-white px-3 py-1.5 text-xs font-bold flex items-center gap-1 disabled:opacity-40"
                >
                  <Share2 className="w-3.5 h-3.5 text-[#C9A961]" />
                  <span>مشاركة الجرد</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className={`rounded-xl border p-3 ${theme.secondaryBox}`}>
                  <span className={`text-[10px] block ${theme.textSecondary}`}>الأصناف النشطة</span>
                  <strong className="text-base font-mono">{inventoryAudit.totalSkus} صنف</strong>
                </div>
                <div className={`rounded-xl border p-3 ${theme.secondaryBox}`}>
                  <span className={`text-[10px] block ${theme.textSecondary}`}>إجمالي الوحدات الأساسية</span>
                  <strong className="text-base font-mono">{inventoryAudit.totalBaseUnits}</strong>
                </div>
                <div className={`rounded-xl border p-3 ${theme.secondaryBox}`}>
                  <span className={`text-[10px] block ${theme.textSecondary}`}>قيمة التكلفة</span>
                  <strong className="text-sm font-mono">{formatCurrency(inventoryAudit.totalCostValue)}</strong>
                </div>
                <div className={`rounded-xl border p-3 ${theme.secondaryBox}`}>
                  <span className={`text-[10px] block ${theme.textSecondary}`}>القيمة البيعية</span>
                  <strong className="text-sm font-mono text-[#C9A961]">{formatCurrency(inventoryAudit.totalRetailValue)}</strong>
                </div>
              </div>

              <div className="rounded-xl border border-emerald-400/50 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 flex items-center justify-between text-xs">
                <span className="font-bold">الربح المتوقع من المخزون:</span>
                <strong className="font-mono text-sm text-emerald-700 dark:text-emerald-300">
                  {formatCurrency(inventoryAudit.expectedGrossProfit)}
                </strong>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
                <div className="rounded-xl border p-2">
                  <strong className="block font-mono text-amber-600 text-sm">{inventoryAudit.lowStockProducts.length}</strong>
                  <span>منخفض المخزون</span>
                </div>
                <div className="rounded-xl border p-2">
                  <strong className="block font-mono text-red-600 text-sm">{inventoryAudit.expiredProducts.length}</strong>
                  <span>منتهي الصلاحية</span>
                </div>
                <div className="rounded-xl border p-2">
                  <strong className="block font-mono text-amber-500 text-sm">{inventoryAudit.nearExpiryProducts.length}</strong>
                  <span>قريب الانتهاء</span>
                </div>
              </div>

              <div className="space-y-1.5">
                <h3 className="text-xs font-bold">ملخص التصنيفات:</h3>
                {inventoryAudit.categories.map((cat) => (
                  <div key={cat.category} className={`rounded-xl border p-2.5 flex items-center justify-between text-xs ${theme.secondaryBox}`}>
                    <div>
                      <b className="block">{cat.category}</b>
                      <span className={`text-[10px] ${theme.textMuted}`}>
                        {cat.productCount} صنف · {cat.totalUnits} وحدة
                      </span>
                    </div>
                    <span className="font-mono font-bold text-[#C9A961]">{formatCurrency(cat.retailValue)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'financial' && (
            <div className={card}>
              <h2 className="text-sm font-bold">الإدارة المالية والضرائب</h2>
              <label className={label}>
                الرقم الضريبي / السجل التجاري
                <input disabled={isRestricted} value={taxNumber} onChange={(e) => setTaxNumber(e.target.value)} placeholder="أدخل الرقم الرسمي" className={input} />
              </label>
              {switchRow('تفعيل الضريبة النسبية (VAT)', 'إضافة الضريبة إلى الفواتير المحسوبة', vatEnabled, () => setVatEnabled((v) => !v), isRestricted)}
              <label className={label}>
                نسبة الضريبة %
                <input disabled={isRestricted} type="number" min="0" max="100" value={vatPercent} onChange={(e) => setVatPercent(e.target.value)} className={input} />
              </label>
              <button
                disabled={isRestricted}
                onClick={() => {
                  db.saveSharedPreferences({
                    tax_registration_number: taxNumber.trim(),
                    vat_enabled: vatEnabled,
                    vat_percent: Number(vatPercent) || 0,
                  });
                  notify('تم حفظ إعدادات الضريبة والرقم الرسمي');
                }}
                className="w-full min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 active:scale-[0.99] py-3 text-sm font-bold text-white shadow-xs transition disabled:opacity-40"
              >
                حفظ إعدادات الإدارة المالية
              </button>
            </div>
          )}

          {section === 'subscription' && (
            <div className={card}>
              <h2 className="text-sm font-bold">حالة الاشتراك والترخيص والباقات</h2>
              <div className={`rounded-xl border p-3 space-y-1 text-xs ${theme.secondaryBox}`}>
                <p>
                  الحالة الحالية: <b>{isRestricted ? (restriction.reason === 'expired' ? 'منتهي' : 'موقوف') : subStatus.isExpired ? 'منتهي' : 'نشط'}</b>
                </p>
                {subscriptionStart && (
                  <p>
                    تاريخ بدء الاشتراك: <b>{new Date(subscriptionStart).toLocaleDateString('ar-YE')}</b>
                  </p>
                )}
                <p>
                  تاريخ الانتهاء: <b>{new Date(subscriptionEnd).toLocaleDateString('ar-YE')}</b>
                </p>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-bold text-[#C9A961]">الباقات المتاحة للتفعيل:</h3>
                {packages.length === 0 ? (
                  <p className={`text-xs ${theme.textMuted}`}>لا توجد باقات مضافة حالياً.</p>
                ) : (
                  packages.map((pkg) => (
                    <div key={pkg.id} className={`rounded-xl border p-3 flex items-center justify-between gap-2 ${theme.secondaryBox}`}>
                      <div>
                        <b className="text-xs block">{pkg.name}</b>
                        <span className={`text-[10px] ${theme.textSecondary}`}>
                          {pkg.duration_days} يوم · {formatCurrency(pkg.price)}
                        </span>
                        {pkg.description && <p className={`text-[10px] mt-0.5 ${theme.textMuted}`}>{pkg.description}</p>}
                      </div>
                      <a
                        href={`https://wa.me/${OWNER_SUPPORT_WHATSAPP_DIGITS}?text=${encodeURIComponent(
                          buildPackageActivationMessage(pkg.name, pkg.duration_days, pkg.price, storeName),
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 rounded-xl bg-[#25D366] text-white px-3 py-2 text-[11px] font-bold"
                      >
                        تفعيل الباقة
                      </a>
                    </div>
                  ))
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <a href={`tel:${OWNER_SUPPORT_PHONE}`} className="rounded-xl bg-emerald-700 p-3 text-center text-xs font-bold text-white">
                  <PhoneCall className="mx-auto mb-1 h-4 w-4" />
                  اتصال
                </a>
                <a
                  href={`https://wa.me/${OWNER_SUPPORT_WHATSAPP_DIGITS}?text=${encodeURIComponent('أريد تجديد اشتراك متجري: ' + storeName)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl bg-[#25D366] p-3 text-center text-xs font-bold text-white"
                >
                  <MessageSquare className="mx-auto mb-1 h-4 w-4" />
                  واتساب
                </a>
                <a href={`sms:${OWNER_SUPPORT_PHONE}`} className="rounded-xl bg-slate-700 p-3 text-center text-xs font-bold text-white">
                  <Send className="mx-auto mb-1 h-4 w-4" />
                  SMS
                </a>
              </div>
              <p className="text-center text-xs" dir="ltr">
                {OWNER_SUPPORT_PHONE}
              </p>
            </div>
          )}

          {section === 'about' && (
            <div className={card}>
              <h2 className="text-sm font-bold">حول التطبيق والدعم</h2>
              <p className="text-xs">
                رقم إصدار التطبيق الحالي: <b className="font-mono">{APP_VERSION}</b>
              </p>
              <div className="grid gap-2">
                <button
                  type="button"
                  disabled={isRestricted}
                  onClick={() => void handleShareApp()}
                  className="rounded-xl bg-[#0B3D2E] text-white p-3 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-40"
                >
                  <Share2 className="w-4 h-4 text-[#C9A961]" />
                  <span>مشاركة التطبيق (رابط التحميل الرسمي)</span>
                </button>
                <button type="button" onClick={() => setShowQuickGuide(true)} className="rounded-xl border p-3 text-right text-xs font-bold">
                  دليل الاستخدام السريع
                </button>
                <a
                  href={`https://wa.me/${OWNER_SUPPORT_WHATSAPP_DIGITS}?text=${encodeURIComponent('طلب دعم فني لتطبيق بقالتي برو')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl border p-3 text-xs font-bold"
                >
                  التواصل مع الدعم الفني للمنصة (
                  <span dir="ltr" className="inline-block font-mono">
                    {OWNER_SUPPORT_PHONE}
                  </span>
                  )
                </a>
              </div>
            </div>
          )}
        </main>
      </div>

      {showQuickGuide && (
        <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4 overflow-y-auto overscroll-contain" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="quick-guide-title" className={`${theme.cardBg} w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 border ${theme.borderColor} shadow-2xl`}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="quick-guide-title" className="text-base font-bold">دليل الاستخدام السريع</h2>
                <p className={`mt-1 text-xs ${theme.textSecondary}`}>استخدم القائمة الرئيسية للتنقل بين الشاشات، ثم اختر الإجراء المناسب.</p>
              </div>
              <button type="button" onClick={() => setShowQuickGuide(false)} aria-label="إغلاق الدليل" className="rounded-lg border px-3 py-1.5 text-xs font-bold">إغلاق</button>
            </div>
            <div className="space-y-3 text-xs leading-relaxed">
              <article><h3 className="font-bold">تسجيل الدخول</h3><p>أدخل رقم الهاتف وكلمة المرور ثم اضغط «دخول». استخدم إنشاء حساب عند عدم وجود حساب، واتصل بالإنترنت للدخول السحابي.</p></article>
              <article><h3 className="font-bold">البيع</h3><p>من شاشة البيع ابحث عن صنف أو امسح باركوده، واضغط الصنف لإضافته إلى السلة. غيّر الكمية أو احذف الصنف، ثم اختر العميل وطريقة الدفع. استخدم «إتمام البيع» لحفظ الفاتورة؛ ويمكن حفظها معلقة أو فتح فاتورة معلقة لاحقاً.</p></article>
              <article><h3 className="font-bold">المخزون</h3><p>ابحث عن الأصناف أو اضغط «إضافة صنف» لإدخال الاسم والباركود والأسعار والكمية والوحدة والصلاحية. استخدم «مسح» لقراءة الباركود، وأزرار تعديل السعر/المخزون أو تعطيل الصنف لإدارة الموجود.</p></article>
              <article><h3 className="font-bold">العملاء والديون</h3><p>أضف عميلاً بالاسم والهاتف، وسجّل سقف الائتمان أو ديناً سابقاً عند الحاجة. من بطاقة العميل استخدم «تسديد» لتسجيل دفعة، و«كشف حساب» لمراجعة الفواتير، أو «مرتجع» لتسوية الدين.</p></article>
              <article><h3 className="font-bold">المرتجعات</h3><p>اختر «مرتجع من فاتورة» للبحث عن فاتورة وصنف وكمية مرتجعة، أو «مرتجع دائن» لتحديد العميل المدين والمبلغ المراد خصمه. راجع سجل العمليات بعد الحفظ.</p></article>
              <article><h3 className="font-bold">المصروفات</h3><p>أضف مصروفاً مع تفاصيله ومبلغه وتاريخه، واستخدم البحث وفلاتر التاريخ لمراجعة السجل. يمكن فتح الإيصال أو حذف السجل من إجراءاته.</p></article>
              <article><h3 className="font-bold">التقارير</h3><p>حدد فترة «من تاريخ» و«إلى تاريخ»، ثم اضغط «تحديث» لعرض المبيعات والمرتجعات وصافي المبيعات والربح التقديري والديون والمخزون المنخفض. استخدم «مشاركة التقرير» أو النسخ عند توفرهما.</p></article>
              <article><h3 className="font-bold">الإعدادات</h3><p>تضم القائمة الجانبية بيانات المتجر، رسائل الإدارة، البيع والإيصالات، الأمان، الأجهزة الطرفية، النسخ الاحتياطي، جرد المخزون، المالية، الاشتراك، حول التطبيق، والمظهر. اضغط «حفظ» بعد تعديل البيانات أو إعدادات الإيصال. من الأمان غيّر كلمة المرور والبصمة والقفل؛ ومن النسخ أنشئ نسخة أو استعدها. «مشاركة التطبيق» يرسل رابط التنزيل الرسمي، والدليل الحالي يشرح بقية الشاشات.</p></article>
            </div>
          </section>
        </div>
      )}

      {showBiometricPrompt && (
        <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 overflow-y-auto overscroll-contain">
          <form onSubmit={(e) => void confirmEnableBiometric(e)} className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 border ${theme.borderColor} shadow-2xl`}>
            <h3 className="font-bold text-sm">تفعيل بصمة الدخول</h3>
            <p className="text-xs text-gray-500">أدخل كلمة المرور الحالية لتأكيد تفعيل الدخول ببصمة الهاتف.</p>
            <input type="password" value={biometricPwd} onChange={(e) => setBiometricPwd(e.target.value)} placeholder="كلمة المرور الحالية" className={input} required />
            <div className="grid grid-cols-2 gap-2">
              <button className="min-h-[46px] rounded-xl bg-emerald-700 hover:bg-emerald-800 py-2.5 text-sm font-bold text-white transition">تفعيل البصمة</button>
              <button type="button" onClick={() => setShowBiometricPrompt(false)} className="min-h-[46px] rounded-xl border py-2.5 text-sm font-semibold hover:bg-black/5 dark:hover:bg-white/5 transition">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {showClearConfirm && (
        <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4 overflow-y-auto overscroll-contain">
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 border border-red-400 shadow-2xl`}>
            <h3 className="font-bold text-sm text-red-600">تأكيد مسح البيانات المحلية</h3>
            <p className="text-xs leading-relaxed">سيتم حذف كافة بيانات المتجر المحلية من هذا الجهاز وإعادته للوضع الافتراضي دون المساس بالنسخ السحابية.</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  db.resetToDefaults();
                  db.saveSharedPreferences({
                    google_drive_connected: false,
                    google_drive_email: '',
                    google_drive_store_folder_id: '',
                    google_drive_root_folder_id: '',
                    google_drive_backups_folder_id: '',
                    google_drive_initial_snapshot_done: false,
                    google_drive_last_uploaded_sha256: '',
                    google_drive_base_snapshot_id: '',
                    google_drive_base_snapshot_file: '',
                    google_drive_base_snapshot_sha256: '',
                    google_drive_incremental_chain_len: 0,
                  });
                  load();
                  setShowClearConfirm(false);
                  notify('تم مسح بيانات المتجر المحلية');
                }}
                className="min-h-[46px] rounded-xl bg-red-700 hover:bg-red-800 py-2.5 text-sm font-bold text-white transition"
              >
                موافق، امسح
              </button>
              <button type="button" onClick={() => setShowClearConfirm(false)} className="min-h-[46px] rounded-xl border py-2.5 text-sm font-bold hover:bg-black/5 dark:hover:bg-white/5 transition">
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteAccountConfirm && (
        <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4 overflow-y-auto overscroll-contain">
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 border-2 border-red-600 shadow-2xl`}>
            <h3 className="font-bold text-sm text-red-600">تسجيل الخروج وحذف الحساب محلياً</h3>
            <p className="text-xs leading-relaxed">
              تنبيه: سيؤدي هذا الإجراء إلى حذف جميع بيانات هذا الحساب من هذا الجهاز وتسجيل الخروج فوراً. لن يؤثر ذلك على بيانات السحابة إن وُجدت نسخة سحابية محفوظة مسبقاً.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isRestricted}
                onClick={() => void handleConfirmDeleteAccountAndLogout()}
                className="min-h-[46px] rounded-xl bg-[#8B2E2E] hover:bg-[#732323] py-2.5 text-sm font-bold text-white transition disabled:opacity-40"
              >
                موافق
              </button>
              <button type="button" onClick={() => setShowDeleteAccountConfirm(false)} className="min-h-[46px] rounded-xl border py-2.5 text-sm font-bold hover:bg-black/5 dark:hover:bg-white/5 transition">
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {showReminderEditor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reminder-editor-title"
        >
          <div className={`w-full max-w-md max-h-[90vh] overflow-y-auto space-y-3 rounded-2xl border p-5 shadow-2xl ${theme.cardBg} ${theme.borderColor}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 id="reminder-editor-title" className="text-base font-bold">
                تعديل رسالة تذكير الديون
              </h3>
              <button
                type="button"
                aria-label="إغلاق"
                onClick={() => setShowReminderEditor(false)}
                className="min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center text-xs font-bold hover:bg-black/5 dark:hover:bg-white/5"
              >
                ✕
              </button>
            </div>
            <p className={`text-xs leading-relaxed ${theme.textSecondary}`}>
              اضغط على أي متغير لإدراجه تلقائياً داخل الرسالة عند الإرسال:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {([
                ['{customer_name}', 'اسم العميل'],
                ['{store_name}', 'اسم المتجر'],
                ['{total_debt}', 'إجمالي الدين'],
                ['{due_date_line}', 'سطر موعد السداد'],
              ] as const).map(([token, labelText]) => (
                <button
                  key={token}
                  type="button"
                  onClick={() => setReminderDraft((prev) => `${prev}${prev && !prev.endsWith(' ') && !prev.endsWith('\n') ? ' ' : ''}${token}`)}
                  className="min-h-[40px] rounded-lg border border-emerald-700/35 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-1 text-[11px] font-bold text-emerald-900 dark:text-emerald-100"
                >
                  + {labelText}
                </button>
              ))}
            </div>
            <textarea
              value={reminderDraft}
              onChange={(e) => setReminderDraft(e.target.value)}
              rows={7}
              className={`${input} text-xs leading-relaxed`}
              placeholder="اكتب نص رسالة التذكير هنا..."
            />
            <div className={`rounded-xl border p-3 space-y-1 text-xs ${isDarkMode ? 'bg-[#0E1613] border-emerald-900/60 text-gray-200' : 'bg-gray-50 border-gray-200 text-gray-800'}`}>
              <p className="text-[11px] font-bold opacity-75">معاينة الرسالة:</p>
              <p className="whitespace-pre-wrap leading-relaxed">
                {renderCustomPaymentReminderTemplate(
                  reminderDraft.trim() ? reminderDraft : DEFAULT_PAYMENT_REMINDER_TEMPLATE,
                  {
                    storeName: storeName || 'متجرك',
                    customerName: 'أحمد محمد',
                    totalDebtText: formatCurrency(5000),
                    formattedDue: '2026-12-30',
                  },
                )}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  const trimmed = reminderDraft.trim();
                  db.saveSharedPreferences({
                    custom_payment_reminder_template: trimmed && trimmed !== DEFAULT_PAYMENT_REMINDER_TEMPLATE ? trimmed : '',
                  });
                  setShowReminderEditor(false);
                  notify('تم حفظ رسالة تذكير الديون');
                }}
                className="min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 py-2.5 text-sm font-bold text-white transition"
              >
                حفظ الرسالة
              </button>
              <button
                type="button"
                onClick={() => {
                  setReminderDraft(DEFAULT_PAYMENT_REMINDER_TEMPLATE);
                  db.saveSharedPreferences({ custom_payment_reminder_template: '' });
                  notify('تمت إعادة ضبط رسالة التذكير للوضع الافتراضي');
                }}
                className="min-h-[48px] rounded-xl border py-2.5 text-xs font-bold hover:bg-black/5 dark:hover:bg-white/5 transition"
              >
                إعادة الضبط للرسالة الافتراضية
              </button>
            </div>
          </div>
        </div>
      )}

      {showPassword && (
        <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 overflow-y-auto overscroll-contain">
          <form onSubmit={changePassword} className={`${theme.cardBg} w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 border border-[#C9A961]/40 shadow-2xl`}>
            <h3 className="font-bold text-sm">تغيير كلمة المرور</h3>
            <p className={`text-xs leading-relaxed ${theme.textSecondary}`}>
              أدخل كلمة المرور الحالية أو المؤقتة التي منحتك إياها الإدارة، ثم اختر كلمة مرور جديدة قوية من 8 أحرف على الأقل لحماية حسابك.
            </p>
            {passwordError && (
              <div role="alert" className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/60 p-2.5 text-xs font-bold text-red-700 dark:text-red-200">
                {passwordError}
              </div>
            )}
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => {
                setCurrentPassword(e.target.value);
                if (passwordError) setPasswordError('');
              }}
              placeholder="كلمة المرور الحالية أو المؤقتة"
              className={input}
              required
            />
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordError) setPasswordError('');
              }}
              placeholder="كلمة المرور الجديدة (8 أحرف على الأقل)"
              className={input}
              required
            />
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (passwordError) setPasswordError('');
              }}
              placeholder="تأكيد كلمة المرور الجديدة"
              className={input}
              required
            />
            <div className="grid grid-cols-2 gap-2">
              <button type="submit" disabled={passwordBusy} className="min-h-[46px] rounded-xl bg-emerald-700 hover:bg-emerald-800 py-2.5 text-sm font-bold text-white transition disabled:opacity-50">
                {passwordBusy ? 'جارٍ التغيير…' : 'حفظ كلمة المرور'}
              </button>
              <button
                type="button"
                disabled={passwordBusy}
                onClick={() => {
                  setShowPassword(false);
                  setPasswordError('');
                }}
                className="min-h-[46px] rounded-xl border py-2.5 text-sm font-bold hover:bg-black/5 dark:hover:bg-white/5 transition"
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
