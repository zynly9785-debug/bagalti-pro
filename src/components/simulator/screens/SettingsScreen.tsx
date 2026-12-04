import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  Trash2,
  Plus,
  BookOpen,
  FolderCheck,
  RotateCcw,
  Clock,
} from 'lucide-react';
import { db } from '../../../db/sqlite-simulation.ts';
import { getSubscriptionStatus, formatCurrency } from '../../../utils/pureLogic.ts';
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
import { createCloudSnapshot, restoreCloudSnapshot } from '../../../services/syncService.ts';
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
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  getBluetoothDiagnostics,
  listPairedBluetoothPrinters,
  normalizeBluetoothAddress,
  openBluetoothSettings,
  printReceiptOverBluetooth,
  removeSavedBluetoothPrinterRecord,
  saveBluetoothPrinterRecord,
  type PairedBluetoothDevice,
} from '../../../services/bluetoothPrinter.ts';
import { QuickUserGuideModal } from '../QuickUserGuideModal.tsx';
import {
  downloadDailyBackupJson,
  getDailyBackupStatus,
  refreshDailyBackupFilesList,
  restoreAllLocalDailyBackups,
  restoreFromSelectedBackupFiles,
  subscribeDailyBackupStatus,
  type DailyBackupStatus,
} from '../../../services/dailyLocalBackup.ts';
import {
  getCloudBackupFrequencyLabel,
  getNextCloudBackupAt,
  isDeletionWarningNotification,
  stripDeletionWarningMarker,
  type CloudBackupFrequency,
} from '../../../utils/cloudBackupSchedule.ts';

const sections = [
  ['general', 'بيانات المتجر', Store],
  ['notifications', 'رسائل إدارة التطبيق', Bell],
  ['sales', 'البيع والإيصالات', ShoppingCart],
  ['security', 'الأمان والدخول', Shield],
  ['peripherals', 'الأجهزة الطرفية', Printer],
  ['backup', 'النسخ والبيانات', Database],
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
  isActive?: boolean;
  navigationKey?: number;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
  onBack?: () => void;
}

export const SettingsScreen: React.FC<Props> = ({
  storeId,
  initialSection,
  initialOpenPasswordModal = false,
  isActive = true,
  navigationKey = 0,
  onNavigate,
  onBack,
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
  const [biometric, setBiometric] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [autoLock, setAutoLock] = useState<1 | 5 | 15 | 30 | 60>(5);
  const [showPassword, setShowPassword] = useState(initialOpenPasswordModal);
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);

  // In-app confirmation / prompt modals (replaces window.confirm / window.prompt)
  const [showBiometricPrompt, setShowBiometricPrompt] = useState(false);
  const [biometricPwd, setBiometricPwd] = useState('');
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showDeleteAccountConfirm, setShowDeleteAccountConfirm] = useState(false);
  const [showQuickGuide, setShowQuickGuide] = useState(false);

  const [printer, setPrinter] = useState('غير مربوط');
  const [barcodeSource, setBarcodeSource] = useState<'camera' | 'external'>('camera');
  const [printerAddress, setPrinterAddress] = useState('');
  const [pairedPrinters, setPairedPrinters] = useState<PairedBluetoothDevice[]>([]);
  const [printerBusy, setPrinterBusy] = useState(false);
  const [btSettingsBusy, setBtSettingsBusy] = useState(false);
  const [testingPrint, setTestingPrint] = useState(false);
  const [hasSearchedPrinters, setHasSearchedPrinters] = useState(false);
  const [awaitingBtReturn, setAwaitingBtReturn] = useState(false);
  const [printerStatus, setPrinterStatus] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [showManualPrinterForm, setShowManualPrinterForm] = useState(false);
  const [manualPrinterName, setManualPrinterName] = useState('');
  const [manualPrinterAddress, setManualPrinterAddress] = useState('');
  const [cloudFrequency, setCloudFrequency] = useState<CloudBackupFrequency>('manual');
  const [lastCloudSnapshotAt, setLastCloudSnapshotAt] = useState<string>('');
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
  const [dailyBackupStatus, setDailyBackupStatus] = useState<DailyBackupStatus>(() => getDailyBackupStatus());
  const [localBackupBusy, setLocalBackupBusy] = useState(false);
  const [localRestoreBusy, setLocalRestoreBusy] = useState(false);
  const [lastRestoreReport, setLastRestoreReport] = useState('');

  const restriction = db.getStoreRestriction(storeId);
  const isRestricted = restriction.restricted;

  const notify = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(''), 4200);
  };

  useEffect(() => {
    if (initialSection) setSection(initialSection);
    if (initialOpenPasswordModal) {
      setSection('security');
      setPasswordError('');
      setShowPassword(true);
    }
  }, [initialSection, initialOpenPasswordModal, navigationKey]);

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
    setBiometric(!!p.biometric_enabled);
    setMustChangePassword(!!p.must_change_password);
    setAutoLock(p.auto_lock_minutes || 5);
    setPrinter(p.thermal_printer || 'غير مربوط');
    setPrinterAddress(p.thermal_printer_address || '');
    setBarcodeSource(p.barcode_source || 'camera');
    setCloudFrequency(p.cloud_backup_frequency || 'manual');
    setLastCloudSnapshotAt(p.last_cloud_snapshot_at || '');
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
    if (supabase && prefs.cloud_store_id) {
      void supabase.auth.getSession().then(({ data: sessionData }) => {
        if (!sessionData.session || !supabase) return;
        void supabase
          .from('subscription_packages')
          .select('id,name,duration_days,price,description,is_active')
          .eq('is_active', true)
          .not('name', 'like', `${NOTIFICATION_RELAY_PREFIX}%`)
          .then(({ data }) => {
            const visiblePackages = (data || []).filter((pkg: any) => !isNotificationRelayPackage(pkg));
            if (visiblePackages.length) {
              setPackages(
                visiblePackages.map((pkg: any, idx: number) => ({
                  id: Number(pkg.id) || idx + 1,
                  name: String(pkg.name),
                  duration_days: Number(pkg.duration_days),
                  price: Number(pkg.price),
                  description: pkg.description || '',
                  is_active: 1,
                })),
              );
            }
          });
      });
    }
    void refreshNotifications(false);
    return subscribeToStoreNotifications(storeId, prefs.cloud_store_id, (updatedList) => {
      setNotifications(updatedList);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  useEffect(() => {
    if (!isActive) return;
    setNotifications(db.getStoreNotifications(storeId));
    setMustChangePassword(!!db.getSharedPreferences().must_change_password);
    const u = db.findUserById(storeId);
    if (u) {
      setSubscriptionEnd(u.subscription_end || Date.now());
      setSubscriptionStart(u.subscription_start);
    }
  }, [isActive, storeId]);

  useEffect(() => {
    return subscribeDailyBackupStatus(setDailyBackupStatus);
  }, []);

  useEffect(() => {
    const onCloudSnap = (event: Event) => {
      const custom = event as CustomEvent<{ createdAt?: string }>;
      setLastCloudSnapshotAt(custom.detail?.createdAt || db.getSharedPreferences().last_cloud_snapshot_at || '');
    };
    window.addEventListener('bagalati:cloud-snapshot-created', onCloudSnap);
    return () => window.removeEventListener('bagalati:cloud-snapshot-created', onCloudSnap);
  }, []);

  useEffect(() => {
    if (section === 'notifications') {
      void refreshNotifications(false);
    }
    if (section === 'backup' && isActive) {
      void refreshDailyBackupFilesList();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, storeId, isActive]);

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
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setLocalRestoreBusy(true);
    try {
      const summary = await restoreFromSelectedBackupFiles(files, storeId);
      load();
      const report = `تمت استعادة ${summary.filesRestored} ملف بدون تكرار (${summary.productsCount} منتج، ${summary.customersCount} عميل، ${summary.salesCount} فاتورة، ${summary.paymentsCount} سند قبض، ${summary.expensesCount} سند صرف، ${summary.reportsCount} تقرير).`;
      setLastRestoreReport(report);
      notify('تمت استعادة قاعدة البيانات بنجاح بدون تكرار');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'تعذرت قراءة ملفات النسخة الاحتياطية');
    } finally {
      setLocalRestoreBusy(false);
      e.target.value = '';
    }
  };

  const handleRestoreAllLocal = async () => {
    if (isRestricted) {
      notify('الحساب مقيد — مسموح إنشاء النسخ الاحتياطية فقط');
      return;
    }
    setLocalRestoreBusy(true);
    try {
      const summary = await restoreAllLocalDailyBackups(storeId);
      load();
      const report = `تم استرجاع جميع النسخ المحلية (${summary.filesRestored} ملف) بدون أي تكرار — ${summary.productsCount} منتج، ${summary.customersCount} عميل، ${summary.salesCount} فاتورة، ${summary.paymentsCount} سند قبض، ${summary.expensesCount} سند صرف، ${summary.returnsCount} مرتجع، ${summary.reportsCount} تقرير.`;
      setLastRestoreReport(report);
      notify(`تم استرجاع ${summary.filesRestored} ملف محلي بنجاح بدون تكرار`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'تعذر استرجاع النسخ المحلية');
    } finally {
      setLocalRestoreBusy(false);
    }
  };

  const refreshPairedPrinters = useCallback(
    async (silent = false) => {
      setPrinterBusy(true);
      if (!silent) {
        setPrinterStatus(null);
      }
      try {
        const devices = await listPairedBluetoothPrinters();
        setPairedPrinters(devices);
        setHasSearchedPrinters(true);
        const diag = getBluetoothDiagnostics();

        if (!devices.length) {
          const msg = diag.nativePluginAvailable
            ? 'لم يتم العثور على طابعات مقترنة حالياً. تأكد من تشغيل البلوتوث واقتران الطابعة من الزر أعلاه ثم أعد البحث.'
            : diag.webBluetoothSupported
              ? 'لا توجد طابعات مقترنة مسبقاً. اضغط «فتح إعدادات اقتران Bluetooth» أعلاه لاختيار الطابعة، أو أضفها يدوياً.'
              : 'لم يتم العثور على طابعات مقترنة محفوظة. اقترن بالطابعة من إعدادات الجهاز أو أضف بياناتها يدوياً أدناه.';
          setPrinterStatus({ type: 'info', text: msg });
          if (!silent) notify(msg);
          return devices;
        }

        const msg = `تم العثور على ${devices.length} جهاز مقترن. اضغط على الطابعة لربطها.`;
        setPrinterStatus({ type: 'success', text: msg });
        if (!silent) notify(msg);
        return devices;
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : 'تعذر البحث عن الطابعات المقترنة.';
        setPrinterStatus({ type: 'error', text: errMsg });
        if (!silent) notify(errMsg);
        return [];
      } finally {
        setPrinterBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (section !== 'peripherals') return;
    void listPairedBluetoothPrinters()
      .then((devices) => {
        if (devices.length > 0) {
          setPairedPrinters(devices);
        }
      })
      .catch(() => undefined);
  }, [section]);

  useEffect(() => {
    if (section !== 'peripherals' || !awaitingBtReturn) return;
    const handleReturn = () => {
      if (document.visibilityState === 'hidden') return;
      setAwaitingBtReturn(false);
      void refreshPairedPrinters(true);
    };
    window.addEventListener('focus', handleReturn);
    document.addEventListener('visibilitychange', handleReturn);
    return () => {
      window.removeEventListener('focus', handleReturn);
      document.removeEventListener('visibilitychange', handleReturn);
    };
  }, [section, awaitingBtReturn, refreshPairedPrinters]);

  const pairPrinter = async () => {
    await refreshPairedPrinters(false);
  };

  const showBluetoothSettings = async () => {
    setBtSettingsBusy(true);
    setPrinterStatus(null);
    try {
      const result = await openBluetoothSettings();
      if (result.mode === 'native' && result.opened) {
        setAwaitingBtReturn(true);
      }
      if (result.pairedDevice) {
        await connectPrinter(result.pairedDevice);
        const devices = await listPairedBluetoothPrinters().catch(() => [result.pairedDevice!]);
        setPairedPrinters(devices);
        setHasSearchedPrinters(true);
      }
      setPrinterStatus({
        type: result.opened ? 'success' : 'info',
        text: result.message,
      });
      notify(result.message);
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : 'تعذر فتح إعدادات Bluetooth.';
      setPrinterStatus({ type: 'error', text: errMsg });
      notify(errMsg);
    } finally {
      setBtSettingsBusy(false);
    }
  };

  const connectPrinter = async (device: PairedBluetoothDevice) => {
    setPrinterBusy(true);
    setPrinterStatus(null);
    try {
      const connected = await connectBluetoothPrinter(device.address, device.name);
      setPrinter(connected.name);
      setPrinterAddress(connected.address);
      db.saveSharedPreferences({
        thermal_printer: connected.name,
        thermal_printer_address: connected.address,
      });
      const updated = await listPairedBluetoothPrinters().catch(() => pairedPrinters);
      setPairedPrinters(updated);
      const msg = `تم ربط الطابعة بنجاح: ${connected.name}`;
      setPrinterStatus({ type: 'success', text: msg });
      notify(msg);
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : 'تعذر الاتصال بالطابعة';
      setPrinterStatus({ type: 'error', text: errMsg });
      notify(errMsg);
    } finally {
      setPrinterBusy(false);
    }
  };

  const handleDisconnectPrinter = async () => {
    setPrinterBusy(true);
    try {
      await disconnectBluetoothPrinter();
      setPrinter('غير مربوط');
      setPrinterAddress('');
      db.saveSharedPreferences({
        thermal_printer: undefined,
        thermal_printer_address: undefined,
      });
      const msg = 'تم إلغاء ربط الطابعة الحرارية.';
      setPrinterStatus({ type: 'info', text: msg });
      notify(msg);
    } finally {
      setPrinterBusy(false);
    }
  };

  const handleTestPrinter = async () => {
    if (!printerAddress) return;
    setTestingPrint(true);
    setPrinterStatus(null);
    try {
      const testText = [
        storeName || 'بقالتي برو',
        '--------------------------------',
        'اختبار اتصال الطابعة الحرارية',
        `الطابعة: ${printer}`,
        `العنوان: ${printerAddress}`,
        `التاريخ: ${new Date().toLocaleString('ar-YE')}`,
        '--------------------------------',
        'تمت الطباعة بنجاح ✓',
        '',
      ].join('\n');
      await printReceiptOverBluetooth(printerAddress, testText);
      const msg = `تم إرسال صفحة الاختبار إلى الطابعة ${printer}`;
      setPrinterStatus({ type: 'success', text: msg });
      notify(msg);
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : 'تعذر اختبار الطباعة.';
      setPrinterStatus({ type: 'info', text: errMsg });
      notify(errMsg);
    } finally {
      setTestingPrint(false);
    }
  };

  const handleManualPrinterSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanAddr = normalizeBluetoothAddress(manualPrinterAddress);
    const cleanName = manualPrinterName.trim() || (cleanAddr ? `طابعة (${cleanAddr})` : '');
    if (!cleanAddr) {
      setPrinterStatus({ type: 'error', text: 'يرجى إدخال عنوان MAC أو معرف الطابعة (مثال: 00:11:22:33:44:55).' });
      return;
    }
    const newDevice: PairedBluetoothDevice = {
      name: cleanName,
      address: cleanAddr,
      source: 'saved',
      isLikelyPrinter: true,
    };
    const updated = saveBluetoothPrinterRecord(newDevice);
    setPairedPrinters(updated);
    setManualPrinterName('');
    setManualPrinterAddress('');
    setShowManualPrinterForm(false);
    await connectPrinter(newDevice);
  };

  const handleConfirmDeleteAccountAndLogout = async () => {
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

  const card = `rounded-2xl border p-4 space-y-4 ${theme.cardBg}`;
  const label = `block text-xs font-bold ${theme.textPrimary}`;
  const input = `mt-1 w-full rounded-xl border px-3 py-2.5 text-sm ${theme.inputBg}`;
  const switchRow = (title: string, subtitle: string, value: boolean, on: () => void, disabled = false) => (
    <div className={`flex items-center justify-between rounded-xl border p-3 ${theme.secondaryBox}`}>
      <div>
        <p className="text-xs font-bold">{title}</p>
        <p className={`mt-1 text-[10px] ${theme.textSecondary}`}>{subtitle}</p>
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={on}
        className={`relative h-7 w-12 shrink-0 rounded-full disabled:opacity-40 ${value ? 'bg-emerald-700' : 'bg-gray-400'}`}
      >
        <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition ${value ? 'right-0.5' : 'left-0.5'}`} />
      </button>
    </div>
  );

  const subStatus = getSubscriptionStatus(subscriptionEnd);

  return (
    <div className={`flex-1 flex flex-col overflow-hidden ${theme.screenBg}`}>
      <header className="flex items-center justify-between bg-[#0B3D2E] p-3.5 text-white">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => (onBack ? onBack() : onNavigate('dashboard'))} aria-label="رجوع">
            <ArrowRight className="h-5 w-5" />
          </button>
          <div>
            <h1 className="text-sm font-bold">الإعدادات والمظهر والنسخ الاحتياطي</h1>
            <p className="mt-0.5 text-[10px] text-emerald-100">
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

      <div className="flex min-h-0 flex-1">
        <aside className={`w-[116px] sm:w-[138px] shrink-0 overflow-y-auto border-l p-1.5 pb-6 ${theme.cardBg} ${theme.borderColor}`}>
          {sections.map(([id, title, Icon]) => (
            <button
              key={id}
              onClick={() => setSection(id)}
              className={`mb-1 flex w-full items-center justify-between gap-1 rounded-xl px-2 py-2.5 text-right text-[11px] font-bold ${
                section === id ? 'bg-emerald-700 text-white' : ''
              }`}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="leading-tight text-right">{title}</span>
              </span>
              {id === 'notifications' && unreadCount > 0 && (
                <span className="shrink-0 rounded-full bg-red-600 text-white text-[9px] px-1.5 py-0.5 font-mono">
                  {unreadCount}
                </span>
              )}
            </button>
          ))}
        </aside>

        <main className="flex-1 min-w-0 overflow-y-auto p-3 sm:p-4 pb-6 space-y-4">
          {section === 'general' && (
            <div className={card}>
              <div className={`flex items-center gap-3 pb-3 border-b ${theme.borderColor}`}>
                <div className="w-14 h-14 rounded-full overflow-hidden bg-[#080D22] border-2 border-[#C9A961] shadow-md shrink-0">
                  <img
                    src="/assets/aistudio/bagalati-pro-logo_d67f6f1e.jpg"
                    alt="بروفايل التطبيق"
                    className="w-full h-full object-cover scale-[1.14]"
                  />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold truncate">{storeName || 'متجري'}</h2>
                  <p className={`text-[11px] ${theme.textSecondary}`}>ملف المتجر وبروفايل التطبيق</p>
                </div>
              </div>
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
                  className="sm:col-span-2 rounded-xl bg-emerald-700 py-3 text-xs font-bold text-white disabled:opacity-40"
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
                  {notifications.map((n) => {
                    const isDeletionWarning = isDeletionWarningNotification(n);
                    const cleanMessage = stripDeletionWarningMarker(n.message);
                    return (
                      <div
                        key={n.id}
                        onClick={() => {
                          void markCloudNotificationRead(storeId, n).then(() => {
                            setNotifications(db.getStoreNotifications(storeId));
                          });
                        }}
                        className={`rounded-xl border p-3 cursor-pointer space-y-2 ${
                          isDeletionWarning
                            ? 'border-red-500 bg-red-50/90 dark:bg-red-950/40'
                            : n.read_at
                              ? theme.secondaryBox
                              : 'border-[#C9A961] bg-amber-50/70 dark:bg-amber-950/30'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <strong className={`text-xs ${isDeletionWarning ? 'text-red-700 dark:text-red-300' : ''}`}>
                            {n.title}
                          </strong>
                          {!n.read_at && <span className="text-[9px] bg-red-600 text-white px-1.5 py-0.5 rounded-full font-bold">جديد</span>}
                        </div>
                        <p className={`text-xs leading-relaxed ${theme.textPrimary}`}>{cleanMessage}</p>
                        {isDeletionWarning && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void markCloudNotificationRead(storeId, n).then(() => {
                                setNotifications(db.getStoreNotifications(storeId));
                              });
                              setSection('subscription');
                              notify('اختر الباقة المناسبة أو تواصل مع الإدارة لتجديد الاشتراك والحفاظ على بياناتك');
                            }}
                            className="w-full rounded-xl bg-[#0B3D2E] hover:bg-[#06231A] text-white py-2 px-3 text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#C9A961]" />
                            <span>تجديد الاشتراك الآن وحفظ بياناتي</span>
                          </button>
                        )}
                        <p className={`text-[10px] font-mono ${theme.textMuted}`}>
                          {n.sender ? `${n.sender} · ` : ''}
                          {n.created_at.replace('T', ' ').slice(0, 16)}
                        </p>
                      </div>
                    );
                  })}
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
              <button disabled={isRestricted} onClick={saveSales} className="w-full rounded-xl bg-emerald-700 py-3 text-xs font-bold text-white disabled:opacity-40">
                حفظ إعدادات البيع والإيصالات
              </button>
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
                className="w-full rounded-xl border border-[#C9A961]/60 p-3 text-right text-xs font-bold flex items-center justify-between"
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
              <div className={`rounded-xl border p-3 space-y-2.5 ${theme.secondaryBox}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold flex items-center gap-1.5">
                      <Printer className="h-4 w-4 text-emerald-600" />
                      <span>ربط الطابعة الحرارية</span>
                    </p>
                    <p className={`mt-1 text-[11px] ${theme.textSecondary}`}>
                      الطابعة الحالية: <span className={`font-bold ${theme.textPrimary}`}>{printer}</span>
                    </p>
                    {printerAddress && (
                      <p className={`text-[10px] font-mono ${theme.textMuted}`} dir="ltr">
                        {printerAddress}
                      </p>
                    )}
                  </div>
                  {printerAddress && (
                    <span className="shrink-0 rounded-full bg-emerald-700/15 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 text-[10px] font-bold">
                      مربوطة
                    </span>
                  )}
                </div>

                {printerAddress && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={testingPrint || printerBusy || isRestricted}
                      onClick={() => void handleTestPrinter()}
                      className="rounded-xl border border-emerald-600 py-2 px-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 disabled:opacity-40"
                    >
                      {testingPrint ? 'جارٍ الاختبار…' : 'اختبار الطباعة'}
                    </button>
                    <button
                      type="button"
                      disabled={printerBusy || isRestricted}
                      onClick={() => void handleDisconnectPrinter()}
                      className="rounded-xl border border-red-400 py-2 px-2 text-[11px] font-bold text-red-600 dark:text-red-300 disabled:opacity-40"
                    >
                      إلغاء الربط
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  disabled={btSettingsBusy || printerBusy || isRestricted}
                  onClick={() => void showBluetoothSettings()}
                  className={`w-full rounded-xl border py-2.5 px-3 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-40 ${theme.borderColor} hover:bg-black/5 dark:hover:bg-white/5`}
                >
                  <Bluetooth className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <span>{btSettingsBusy ? 'جارٍ فتح البلوتوث…' : 'فتح إعدادات اقتران Bluetooth'}</span>
                </button>

                <button
                  type="button"
                  disabled={printerBusy || btSettingsBusy || isRestricted}
                  onClick={() => void pairPrinter()}
                  className="w-full rounded-xl bg-emerald-700 hover:bg-emerald-800 py-2.5 px-3 text-xs font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Search className="h-4 w-4" />
                  <span>{printerBusy ? 'جارٍ البحث…' : 'البحث عن الطابعات المقترنة'}</span>
                </button>

                {printerStatus && (
                  <div
                    role="status"
                    className={`rounded-xl border p-2.5 text-[11px] font-semibold ${
                      printerStatus.type === 'error'
                        ? 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200'
                        : printerStatus.type === 'success'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                          : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
                    }`}
                  >
                    {printerStatus.text}
                  </div>
                )}

                {pairedPrinters.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <p className={`text-[10px] font-bold ${theme.textSecondary}`}>
                      الأجهزة المقترنة ({pairedPrinters.length}):
                    </p>
                    {pairedPrinters.map((device) => {
                      const isConnected = normalizeBluetoothAddress(printerAddress) === normalizeBluetoothAddress(device.address);
                      return (
                        <div
                          key={device.address}
                          className={`flex items-center gap-2 rounded-xl border p-2 ${
                            isConnected
                              ? isDarkMode
                                ? 'border-emerald-500 bg-emerald-950/60'
                                : 'border-emerald-600 bg-emerald-50'
                              : `${theme.cardBg} ${theme.borderColor}`
                          }`}
                        >
                          <button
                            type="button"
                            disabled={printerBusy || isRestricted}
                            onClick={() => void connectPrinter(device)}
                            className="flex-1 text-right text-xs disabled:opacity-50"
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="font-bold truncate">{device.name}</span>
                              {device.isLikelyPrinter && (
                                <span className="shrink-0 rounded bg-emerald-700/15 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700 dark:text-emerald-300">
                                  طابعة
                                </span>
                              )}
                            </div>
                            <span className={`block text-[10px] font-mono ${theme.textMuted}`} dir="ltr">
                              {device.address}
                            </span>
                          </button>
                          {device.source === 'saved' && !isConnected && (
                            <button
                              type="button"
                              aria-label={`حذف ${device.name}`}
                              onClick={() => {
                                const updated = removeSavedBluetoothPrinterRecord(device.address);
                                setPairedPrinters(updated);
                              }}
                              className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {hasSearchedPrinters && pairedPrinters.length === 0 && !printerBusy && (
                  <p className={`text-[11px] text-center py-1 ${theme.textMuted}`}>
                    لا توجد طابعات مقترنة ظاهرة حالياً.
                  </p>
                )}

                <div className="pt-1 border-t border-gray-300/40">
                  <button
                    type="button"
                    disabled={isRestricted}
                    onClick={() => setShowManualPrinterForm((v) => !v)}
                    className={`w-full text-[11px] font-bold flex items-center justify-center gap-1 py-1.5 rounded-lg ${theme.textSecondary} hover:bg-black/5 dark:hover:bg-white/5`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{showManualPrinterForm ? 'إخفاء الإدخال اليدوي' : 'إضافة طابعة يدوياً (الاسم / عنوان MAC)'}</span>
                  </button>

                  {showManualPrinterForm && (
                    <form onSubmit={(e) => void handleManualPrinterSave(e)} className="mt-2 space-y-2">
                      <input
                        type="text"
                        placeholder="اسم الطابعة (مثال: XP-58 أو طابعة الكاشير)"
                        value={manualPrinterName}
                        onChange={(e) => setManualPrinterName(e.target.value)}
                        className={input}
                      />
                      <input
                        type="text"
                        dir="ltr"
                        placeholder="عنوان MAC (مثال: 00:11:22:33:44:55)"
                        value={manualPrinterAddress}
                        onChange={(e) => setManualPrinterAddress(e.target.value)}
                        className={`${input} font-mono text-left`}
                      />
                      <button
                        type="submit"
                        disabled={!normalizeBluetoothAddress(manualPrinterAddress) || printerBusy}
                        className="w-full rounded-xl bg-[#0B3D2E] py-2 text-xs font-bold text-white disabled:opacity-40"
                      >
                        حفظ وربط الطابعة
                      </button>
                    </form>
                  )}
                </div>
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
              <h2 className="text-sm font-bold">النسخ الاحتياطي وقاعدة البيانات</h2>

              {/* Automatic 12:00 AM Daily Local Backup Status */}
              <div className={`rounded-xl border p-3 space-y-2.5 ${theme.secondaryBox}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                      <FolderCheck className="h-4 w-4 shrink-0" />
                      <span>النسخ المحلي التلقائي اليومي</span>
                    </p>
                    <p className={`mt-1 text-[11px] leading-relaxed ${theme.textSecondary}`}>
                      مجلد الحفظ: <strong className={theme.textPrimary}>{dailyBackupStatus.folderName}</strong> • يتجدد تلقائياً عند الساعة <strong>12:00 منتصف الليل</strong> مع نسخ كل عملية (فاتورة، مرتجع، سند قبض/صرف، تقرير) فوراً بدون تكرار.
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-emerald-700/15 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                    نشط
                  </span>
                </div>

                <div className={`rounded-lg border px-2.5 py-2 text-[11px] space-y-1 ${theme.cardBg} ${theme.borderColor}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={theme.textSecondary}>ملف اليوم:</span>
                    <span className="font-mono font-bold truncate" dir="ltr">
                      {dailyBackupStatus.todayFileName}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className={theme.textSecondary}>عمليات اليوم المحفوظة:</span>
                    <span className="font-bold">
                      {dailyBackupStatus.todayOperationsCount} عملية · ({dailyBackupStatus.files.length} ملف يومي محفوظ)
                    </span>
                  </div>
                  {dailyBackupStatus.lastSyncedAt && (
                    <div className={`flex items-center justify-between gap-2 text-[10px] ${theme.textMuted}`}>
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        <span>آخر حفظ تلقائي:</span>
                      </span>
                      <span className="font-mono" dir="ltr">
                        {dailyBackupStatus.lastSyncedAt.replace('T', ' ').slice(0, 19)}
                      </span>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-5 gap-1 text-center text-[10px]">
                  <div className={`rounded-lg border p-1.5 ${theme.cardBg} ${theme.borderColor}`}>
                    <div className="font-bold">{dailyBackupStatus.todaySummary.invoices_count}</div>
                    <div className={theme.textMuted}>فواتير</div>
                  </div>
                  <div className={`rounded-lg border p-1.5 ${theme.cardBg} ${theme.borderColor}`}>
                    <div className="font-bold">{dailyBackupStatus.todaySummary.returns_count}</div>
                    <div className={theme.textMuted}>مرتجعات</div>
                  </div>
                  <div className={`rounded-lg border p-1.5 ${theme.cardBg} ${theme.borderColor}`}>
                    <div className="font-bold">{dailyBackupStatus.todaySummary.receipt_vouchers_count}</div>
                    <div className={theme.textMuted}>قبض</div>
                  </div>
                  <div className={`rounded-lg border p-1.5 ${theme.cardBg} ${theme.borderColor}`}>
                    <div className="font-bold">{dailyBackupStatus.todaySummary.expense_vouchers_count}</div>
                    <div className={theme.textMuted}>صرف</div>
                  </div>
                  <div className={`rounded-lg border p-1.5 ${theme.cardBg} ${theme.borderColor}`}>
                    <div className="font-bold">{dailyBackupStatus.todaySummary.reports_count}</div>
                    <div className={theme.textMuted}>تقارير</div>
                  </div>
                </div>

                {dailyBackupStatus.files.length > 0 && (
                  <div className="max-h-28 overflow-y-auto space-y-1 pt-0.5">
                    {dailyBackupStatus.files.slice(0, 7).map((f) => (
                      <div
                        key={f.fileName}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-[10px] ${theme.cardBg} ${theme.borderColor}`}
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-bold block truncate" dir="ltr">
                            {f.fileName}
                          </span>
                          <span className={theme.textMuted}>{f.operationsCount} عملية محفوظة</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            void downloadDailyBackupJson(f.date).then((name) => notify(`تم تنزيل ${name}`));
                          }}
                          className="shrink-0 rounded-md border border-emerald-600/40 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300"
                        >
                          تنزيل
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* One-Click Full Local Restore (Zero Duplicates) */}
              <button
                type="button"
                disabled={isRestricted || localRestoreBusy}
                onClick={() => void handleRestoreAllLocal()}
                className="w-full rounded-xl bg-emerald-700 hover:bg-emerald-800 py-3 px-3 text-xs font-bold text-white flex items-center justify-center gap-2 shadow-sm disabled:opacity-40"
              >
                <RotateCcw className={`h-4 w-4 ${localRestoreBusy ? 'animate-spin' : ''}`} />
                <span>
                  {localRestoreBusy
                    ? 'جارٍ استرجاع جميع الملفات المحلية…'
                    : `استرجاع جميع النسخ المحلية (${dailyBackupStatus.files.length} ملف) بدون تكرار`}
                </span>
              </button>

              {lastRestoreReport && (
                <div role="status" className="rounded-xl border border-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/40 p-2.5 text-[11px] font-semibold text-emerald-900 dark:text-emerald-200">
                  {lastRestoreReport}
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  disabled={localBackupBusy}
                  onClick={async () => {
                    setLocalBackupBusy(true);
                    try {
                      notify(await createLocalBackup(storeId));
                    } catch (e) {
                      notify(e instanceof Error ? e.message : 'تعذر حفظ النسخة');
                    } finally {
                      setLocalBackupBusy(false);
                    }
                  }}
                  className="rounded-xl border border-emerald-600 bg-emerald-50/40 p-3 text-xs font-bold disabled:opacity-40"
                >
                  <Download className="mx-auto mb-2 h-5 w-5 text-emerald-700" />
                  {localBackupBusy ? 'جارٍ التحديث…' : 'حفظ نسخة اليوم (بدون تكرار)'}
                </button>

                <label className={`rounded-xl border p-3 text-center text-xs font-bold ${isRestricted || localRestoreBusy ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}>
                  <Upload className="mx-auto mb-2 h-5 w-5" />
                  استرجاع من ملفات
                  <input type="file" accept=".zip,.json" multiple onChange={(e) => void restore(e)} className="hidden" disabled={isRestricted || localRestoreBusy} />
                </label>

                <button
                  type="button"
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

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const r = await createCloudSnapshot();
                      setLastCloudSnapshotAt(r.createdAt);
                      notify(`تم نسخ بياناتي سحابياً: ${r.recordCount} سجل في النسخة ${r.createdAt.slice(0, 10)}`);
                    } catch (e) {
                      notify(e instanceof Error ? e.message : 'تعذر نسخ البيانات سحابياً');
                    }
                  }}
                  className="rounded-xl border border-emerald-300 bg-emerald-50 px-2 py-3 text-xs font-bold text-emerald-800"
                >
                  نسخ بياناتي سحابياً
                </button>

                <button
                  type="button"
                  disabled={isRestricted}
                  onClick={async () => {
                    try {
                      const r = await restoreCloudSnapshot();
                      notify(`تمت استعادة بياناتي السحابية: ${r.recordCount} سجل من النسخة ${r.createdAt.slice(0, 10)}`);
                    } catch (e) {
                      notify(e instanceof Error ? e.message : 'تعذر استعادة البيانات السحابية');
                    }
                  }}
                  className="rounded-xl border border-blue-300 bg-blue-50 px-2 py-3 text-xs font-bold text-blue-800 disabled:opacity-40"
                >
                  استعادة بياناتي سحابياً
                </button>
              </div>

              <button
                type="button"
                onClick={() => setSection('inventory_audit')}
                className="w-full rounded-xl border border-[#C9A961] bg-amber-50/70 py-2.5 text-xs font-bold text-[#0B3D2E] flex items-center justify-center gap-1.5"
              >
                <ClipboardList className="w-4 h-4 text-[#C9A961]" />
                <span>جرد المخزون الشامل</span>
              </button>

              {/* Cloud Auto-Backup Quick Button (3 Times Daily) + Schedule Select */}
              <div className={`rounded-xl border p-3 space-y-2.5 ${theme.secondaryBox}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-[#0B3D2E] dark:text-[#C9A961]">جدول النسخ السحابي التلقائي</p>
                    <p className={`text-[10px] mt-0.5 ${theme.textSecondary}`}>
                      النظام الحالي: <b>{getCloudBackupFrequencyLabel(cloudFrequency)}</b>
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      cloudFrequency === 'three_times_daily'
                        ? 'bg-emerald-700 text-white'
                        : 'bg-gray-200 text-gray-700 dark:bg-gray-800 dark:text-gray-300'
                    }`}
                  >
                    {cloudFrequency === 'three_times_daily' ? '3 مرات/يوم ✓' : cloudFrequency === 'manual' ? 'يدوي' : 'مجدول'}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={isRestricted}
                  onClick={() => {
                    const nextFreq: CloudBackupFrequency =
                      cloudFrequency === 'three_times_daily' ? 'manual' : 'three_times_daily';
                    setCloudFrequency(nextFreq);
                    db.saveSharedPreferences({ cloud_backup_frequency: nextFreq });
                    window.dispatchEvent(new CustomEvent('bagalati:cloud-schedule-changed'));
                    notify(
                      nextFreq === 'three_times_daily'
                        ? 'تم تفعيل النسخ السحابي التلقائي 3 مرات في اليوم (كل 8 ساعات)'
                        : 'تم إيقاف النسخ السحابي التلقائي وتحويله ليدوي',
                    );
                  }}
                  className={`w-full rounded-xl py-2.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-40 ${
                    cloudFrequency === 'three_times_daily'
                      ? 'border border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                      : 'bg-[#0B3D2E] text-white hover:bg-[#06231A]'
                  }`}
                >
                  <Clock className="w-4 h-4 text-[#C9A961] shrink-0" />
                  <span>
                    {cloudFrequency === 'three_times_daily'
                      ? 'مفعّل: النسخ السحابي التلقائي 3 مرات في اليوم (اضغط للإيقاف)'
                      : 'تفعيل النسخ السحابي التلقائي (3 مرات في اليوم)'}
                  </span>
                </button>

                <label className={label}>
                  أو اختر تكرار النسخ السحابي التلقائي:
                  <select
                    disabled={isRestricted}
                    value={cloudFrequency}
                    onChange={(e) => {
                      const v = e.target.value as CloudBackupFrequency;
                      setCloudFrequency(v);
                      db.saveSharedPreferences({ cloud_backup_frequency: v });
                      window.dispatchEvent(new CustomEvent('bagalati:cloud-schedule-changed'));
                      notify(`تم ضبط النسخ السحابي التلقائي: ${getCloudBackupFrequencyLabel(v)}`);
                    }}
                    className={input}
                  >
                    <option value="manual">متوقف (يدوي فقط)</option>
                    <option value="three_times_daily">3 مرات في اليوم (كل 8 ساعات)</option>
                    <option value="daily">يومياً تلقائياً (كل 24 ساعة)</option>
                    <option value="weekly">أسبوعياً</option>
                    <option value="shift_close">بعد كل إغلاق وردية</option>
                  </select>
                </label>

                <div className={`text-[10px] space-y-0.5 ${theme.textMuted}`}>
                  <p>
                    آخر نسخة سحابية:{' '}
                    <span className="font-mono" dir="ltr">
                      {lastCloudSnapshotAt ? lastCloudSnapshotAt.replace('T', ' ').slice(0, 16) : 'لم يتم بعد'}
                    </span>
                  </p>
                  {(() => {
                    const nextIso = getNextCloudBackupAt(cloudFrequency, lastCloudSnapshotAt);
                    return nextIso ? (
                      <p>
                        موعد النسخة السحابية القادمة:{' '}
                        <span className="font-mono" dir="ltr">
                          {nextIso.replace('T', ' ').slice(0, 16)}
                        </span>
                      </p>
                    ) : null;
                  })()}
                </div>
              </div>

              <label className={label}>
                عدد النسخ المحلية للاحتفاظ بها
                <input
                  disabled={isRestricted}
                  type="number"
                  min="1"
                  value={retainCount}
                  onChange={(e) => {
                    setRetainCount(e.target.value);
                    db.saveSharedPreferences({ backup_retain_count: Number(e.target.value) || 7 });
                  }}
                  className={input}
                />
              </label>

              <button
                type="button"
                disabled={isRestricted}
                onClick={() => setShowClearConfirm(true)}
                className="w-full rounded-xl border border-red-300 bg-red-50 py-3 text-xs font-bold text-red-700 disabled:opacity-40"
              >
                مسح بيانات المتجر من هذا الجهاز
              </button>

              <button
                type="button"
                onClick={() => setShowDeleteAccountConfirm(true)}
                className="w-full rounded-xl bg-[#8B2E2E] py-3 text-xs font-bold text-white flex items-center justify-center gap-1.5"
              >
                <LogOut className="w-4 h-4" />
                <span>تسجيل الخروج وحذف حسابي</span>
              </button>
            </div>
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
                className="w-full rounded-xl bg-emerald-700 py-3 text-xs font-bold text-white disabled:opacity-40"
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
              <div className="flex items-center gap-3">
                <div className="w-16 h-16 rounded-full overflow-hidden bg-[#080D22] border-2 border-[#C9A961] shadow-md shrink-0">
                  <img
                    src="/assets/aistudio/bagalati-pro-logo_d67f6f1e.jpg"
                    alt="بروفايل تطبيق بقالتي الذكية"
                    className="w-full h-full object-cover scale-[1.14]"
                  />
                </div>
                <div>
                  <h2 className="text-sm font-bold">حول التطبيق والدعم</h2>
                  <p className="text-xs mt-1">
                    رقم إصدار التطبيق الحالي: <b className="font-mono">{APP_VERSION}</b>
                  </p>
                </div>
              </div>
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
                <button
                  type="button"
                  onClick={() => setShowQuickGuide(true)}
                  className={`rounded-xl border p-3 text-right text-xs font-bold flex items-center justify-between gap-2 transition ${
                    isDarkMode
                      ? 'border-gray-700 hover:bg-gray-800 text-gray-100'
                      : 'border-gray-200 hover:bg-emerald-50/70 text-gray-800'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                    <span>دليل الاستخدام السريع</span>
                  </span>
                  <span className="text-[11px] font-normal text-emerald-700 dark:text-emerald-400">
                    شرح جميع الشاشات
                  </span>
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

      {showBiometricPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form onSubmit={(e) => void confirmEnableBiometric(e)} className={`${theme.cardBg} w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-2xl p-5 space-y-3`}>
            <h3 className="font-bold text-sm">تفعيل بصمة الدخول</h3>
            <p className="text-xs text-gray-500">أدخل كلمة المرور الحالية لتأكيد تفعيل الدخول ببصمة الهاتف.</p>
            <input type="password" value={biometricPwd} onChange={(e) => setBiometricPwd(e.target.value)} placeholder="كلمة المرور الحالية" className={input} required />
            <div className="grid grid-cols-2 gap-2">
              <button className="rounded-xl bg-emerald-700 py-2.5 text-xs font-bold text-white">تفعيل البصمة</button>
              <button type="button" onClick={() => setShowBiometricPrompt(false)} className="rounded-xl border py-2.5 text-xs">
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      {showClearConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-2xl p-5 space-y-3 border border-red-400`}>
            <h3 className="font-bold text-sm text-red-600">تأكيد مسح البيانات المحلية</h3>
            <p className="text-xs leading-relaxed">سيتم حذف كافة بيانات المتجر المحلية من هذا الجهاز وإعادته للوضع الافتراضي دون المساس بالنسخ السحابية.</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  db.resetToDefaults();
                  load();
                  setShowClearConfirm(false);
                  notify('تم مسح بيانات المتجر المحلية');
                }}
                className="rounded-xl bg-red-700 py-2.5 text-xs font-bold text-white"
              >
                موافق، امسح
              </button>
              <button type="button" onClick={() => setShowClearConfirm(false)} className="rounded-xl border py-2.5 text-xs font-bold">
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteAccountConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className={`${theme.cardBg} w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-2xl p-5 space-y-3 border-2 border-red-600`}>
            <h3 className="font-bold text-sm text-red-600">تسجيل الخروج وحذف الحساب محلياً</h3>
            <p className="text-xs leading-relaxed">
              تنبيه: سيؤدي هذا الإجراء إلى حذف جميع بيانات هذا الحساب من هذا الجهاز وتسجيل الخروج فوراً. لن يؤثر ذلك على بيانات السحابة إن وُجدت نسخة سحابية محفوظة مسبقاً.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleConfirmDeleteAccountAndLogout()}
                className="rounded-xl bg-[#8B2E2E] py-2.5 text-xs font-bold text-white"
              >
                موافق
              </button>
              <button type="button" onClick={() => setShowDeleteAccountConfirm(false)} className="rounded-xl border py-2.5 text-xs font-bold">
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {showPassword && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form onSubmit={changePassword} className={`${theme.cardBg} w-full max-w-sm max-h-[90vh] overflow-y-auto rounded-2xl p-5 space-y-3 border border-[#C9A961]/40`}>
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
              <button type="submit" disabled={passwordBusy} className="rounded-xl bg-emerald-700 py-2.5 text-xs font-bold text-white disabled:opacity-50">
                {passwordBusy ? 'جارٍ التغيير…' : 'حفظ كلمة المرور'}
              </button>
              <button
                type="button"
                disabled={passwordBusy}
                onClick={() => {
                  setShowPassword(false);
                  setPasswordError('');
                }}
                className="rounded-xl border py-2.5 text-xs font-bold"
              >
                إلغاء
              </button>
            </div>
          </form>
        </div>
      )}

      <QuickUserGuideModal
        isOpen={showQuickGuide}
        onClose={() => setShowQuickGuide(false)}
        onNavigateScreen={(targetScreen, targetParams) => {
          setShowQuickGuide(false);
          onNavigate(targetScreen, targetParams);
        }}
      />
    </div>
  );
};
