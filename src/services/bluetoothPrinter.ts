import { Capacitor, registerPlugin } from '@capacitor/core';

export type PairedBluetoothDevice = {
  name: string;
  address: string;
  transport?: 'classic' | 'ble';
};

type BluetoothPrinterPlugin = {
  openBluetoothSettings(): Promise<void>;
  openAppSettings?(): Promise<void>;
  getConnectionStatus?(): Promise<{ supported: boolean; bluetoothEnabled: boolean; permissionGranted: boolean; connected: boolean; name: string; address: string }>;
  listPairedDevices(): Promise<{ devices: PairedBluetoothDevice[] }>;
  discoverPrinters?(): Promise<{ devices: PairedBluetoothDevice[] }>;
  connect(options: { address: string }): Promise<PairedBluetoothDevice>;
  print(options: { text: string; address?: string }): Promise<{ printed?: boolean } | void>;
  testPrint?(options: { address?: string }): Promise<{ printed?: boolean; name?: string; address?: string }>;
  disconnect(): Promise<void>;
};

const bluetoothPrinter = registerPlugin<BluetoothPrinterPlugin>('BluetoothPrinter');

export const openBluetoothSettings = () => bluetoothPrinter.openBluetoothSettings();
export const openBluetoothAppSettings = () => bluetoothPrinter.openAppSettings?.() ?? bluetoothPrinter.openBluetoothSettings();
export const listPairedBluetoothPrinters = async () => (await bluetoothPrinter.listPairedDevices()).devices || [];
export const connectBluetoothPrinter = (address: string) => bluetoothPrinter.connect({ address });
export const printBluetoothReceipt = (text: string, address?: string) => bluetoothPrinter.print({ text, address });
export const disconnectBluetoothPrinter = () => bluetoothPrinter.disconnect();

export async function printReceiptOverBluetooth(address: string, text: string): Promise<void> {
  try {
    await printBluetoothReceipt(text, address);
  } catch {
    await connectBluetoothPrinter(address);
    await printBluetoothReceipt(text, address);
  }
}

export async function discoverNearbyPrintersAction(): Promise<PairedPrintersSearchOutcome> {
  if (!Capacitor.isNativePlatform()) {
    return searchPairedPrintersAction();
  }
  try {
    const res = bluetoothPrinter.discoverPrinters
      ? await bluetoothPrinter.discoverPrinters()
      : await bluetoothPrinter.listPairedDevices();
    const devices = Array.isArray(res?.devices) ? res.devices : [];
    if (devices.length === 0) {
      return {
        devices: [],
        tone: 'info',
        message: 'لم يتم العثور على طابعات قريبة. تأكد من تشغيل الطابعة ووضعها في وضع الاقتران ثم أعد المحاولة.',
      };
    }
    return {
      devices,
      tone: 'success',
      message: `تم العثور على ${devices.length} جهاز/طابعة. اضغط على اسم الطابعة أدناه للاتصال.`,
    };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error || '');
    const permissionDenied = raw.toLowerCase().includes('permission') && raw.toLowerCase().includes('denied');
    return {
      devices: [],
      tone: 'error',
      permissionDenied,
      message: translateBluetoothError(error),
    };
  }
}

export async function testPrintBluetoothPrinterAction(address: string): Promise<{ ok: boolean; message: string }> {
  if (!address || !address.trim()) {
    return { ok: false, message: 'يرجى اختيار طابعة حرارية والاتصال بها أولاً قبل اختبار الطباعة.' };
  }
  if (!Capacitor.isNativePlatform()) {
    return {
      ok: false,
      message: 'اختبار الطباعة الحرارية المباشر يعمل داخل تطبيق Android المثبّت على الهاتف مع طابعة Bluetooth حقيقية.',
    };
  }
  try {
    const res = bluetoothPrinter.testPrint
      ? await bluetoothPrinter.testPrint({ address: address.trim() })
      : await bluetoothPrinter.print({
          address: address.trim(),
          text: '================================\n   Baqalaty Pro POS\n   Test Print OK!\n================================\n',
        });
    if (res && typeof res === 'object' && 'printed' in res && res.printed === false) {
      return { ok: false, message: 'لم يتم تأكيد خروج بيانات الطباعة إلى الطابعة.' };
    }
    return { ok: true, message: 'تم إرسال إيصال الاختبار فعلياً إلى الطابعة بنجاح.' };
  } catch (error) {
    return { ok: false, message: translateBluetoothError(error) };
  }
}

export interface WebBluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: {
    connected?: boolean;
    connect?: () => Promise<unknown>;
    disconnect?: () => void;
  };
}

export interface WebBluetoothNavigatorLike {
  requestDevice?: (options: { acceptAllDevices: boolean; optionalServices?: string[] }) => Promise<WebBluetoothDeviceLike>;
  getDevices?: () => Promise<WebBluetoothDeviceLike[]>;
}

export interface BluetoothActionDeps {
  isNative?: boolean;
  userAgent?: string;
  isEmbeddedFrame?: boolean;
  plugin?: Pick<BluetoothPrinterPlugin, 'openBluetoothSettings' | 'openAppSettings' | 'listPairedDevices' | 'connect'>;
  webBluetooth?: WebBluetoothNavigatorLike | null;
  openIntentUrl?: (url: string) => void;
}

export interface BluetoothSettingsOutcome {
  opened: boolean;
  tone: 'success' | 'info' | 'error';
  message: string;
}

export interface PairedPrintersSearchOutcome {
  devices: PairedBluetoothDevice[];
  tone: 'success' | 'info' | 'error';
  message: string;
  permissionDenied?: boolean;
}

const BLE_THERMAL_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
];

export function translateBluetoothError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const lower = raw.toLowerCase();
  if (!lower) return 'تعذر تنفيذ عملية البلوتوث حالياً. أعد المحاولة.';
  if (lower.includes('permission') && lower.includes('denied')) {
    return 'تم رفض إذن البلوتوث (الأجهزة القريبة). امنح الإذن من إعدادات التطبيق ثم أعد المحاولة.';
  }
  if (lower.includes('bluetooth is disabled') || lower.includes('adapter is disabled')) {
    return 'البلوتوث مغلق في الهاتف حالياً. شغّل البلوتوث ثم اضغط «البحث عن الطابعات المقترنة» مجدداً.';
  }
  if (lower.includes('not supported') || lower.includes('unsupported')) {
    return 'هذا الجهاز أو المتصفح لا يدعم البحث المباشر عن طابعات البلوتوث.';
  }
  if (lower.includes('unable to open bluetooth settings')) {
    return 'تعذر فتح شاشة إعدادات البلوتوث تلقائياً. افتح إعدادات الهاتف ← البلوتوث واقترن بالطابعة يدوياً.';
  }
  if (lower.includes('notfounderror') || lower.includes('user cancelled') || lower.includes('aborterror')) {
    return 'تم إلغاء نافذة اختيار الطابعة.';
  }
  if (lower.includes('securityerror') || lower.includes('permissions policy')) {
    return 'المتصفح أو نافذة المعاينة الحالية تمنع الوصول المباشر للبلوتوث؛ استخدم تطبيق Android أو افتح الموقع مباشرة عبر HTTPS في Chrome.';
  }
  if (lower.includes('unable to connect')) {
    return 'تعذر الاتصال بالطابعة. تأكد أن الطابعة الحرارية مشغلة وقريبة ومقترنة في بلوتوث الهاتف.';
  }
  return raw;
}

function getRuntimeContext(deps?: BluetoothActionDeps) {
  const isNative = deps?.isNative !== undefined ? deps.isNative : Capacitor.isNativePlatform();
  const userAgent = deps?.userAgent !== undefined
    ? deps.userAgent
    : (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const isEmbeddedFrame = deps?.isEmbeddedFrame !== undefined
    ? deps.isEmbeddedFrame
    : (typeof window !== 'undefined' ? window.self !== window.top : false);
  const webBluetooth = deps && 'webBluetooth' in deps
    ? deps.webBluetooth
    : (typeof navigator !== 'undefined' ? ((navigator as unknown as { bluetooth?: WebBluetoothNavigatorLike }).bluetooth ?? null) : null);
  const plugin = deps?.plugin ?? bluetoothPrinter;
  return { isNative, userAgent, isEmbeddedFrame, webBluetooth, plugin };
}

export async function openBluetoothSettingsAction(deps?: BluetoothActionDeps): Promise<BluetoothSettingsOutcome> {
  const { isNative, userAgent, isEmbeddedFrame, webBluetooth, plugin } = getRuntimeContext(deps);

  if (isNative) {
    try {
      await plugin.openBluetoothSettings();
      return {
        opened: true,
        tone: 'success',
        message: 'تم فتح إعدادات البلوتوث في الهاتف. اقترن بالطابعة الحرارية ثم ارجع واضغط «البحث عن الطابعات المقترنة».',
      };
    } catch (error) {
      return {
        opened: false,
        tone: 'error',
        message: translateBluetoothError(error),
      };
    }
  }

  const isAndroidBrowser = /android/i.test(userAgent);
  if (isAndroidBrowser && !isEmbeddedFrame) {
    try {
      const intentUrl = 'intent:#Intent;action=android.settings.BLUETOOTH_SETTINGS;end';
      if (deps?.openIntentUrl) {
        deps.openIntentUrl(intentUrl);
      } else if (typeof window !== 'undefined') {
        window.location.href = intentUrl;
      }
      return {
        opened: true,
        tone: 'info',
        message: 'تم إرسال طلب فتح إعدادات البلوتوث في هاتفك. اقترن بالطابعة ثم عد واضغط «البحث عن الطابعات المقترنة».',
      };
    } catch {
      // Fall through to browser guidance
    }
  }

  if (webBluetooth?.requestDevice && !isEmbeddedFrame) {
    try {
      await webBluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: BLE_THERMAL_PRINTER_SERVICES,
      });
      return {
        opened: true,
        tone: 'success',
        message: 'تم فتح نافذة اقتران البلوتوث في المتصفح. اضغط الآن «البحث عن الطابعات المقترنة» لاختيار الطابعة.',
      };
    } catch (error) {
      return {
        opened: false,
        tone: 'info',
        message: translateBluetoothError(error),
      };
    }
  }

  return {
    opened: false,
    tone: 'info',
    message: 'لفتح إعدادات اقتران بلوتوث النظام مباشرة، شغّل التطبيق من حزمة Android APK المثبتة على الهاتف أو افتح بلوتوث الهاتف من الإعدادات ثم ابحث عن الطابعة.',
  };
}

export async function searchPairedPrintersAction(deps?: BluetoothActionDeps): Promise<PairedPrintersSearchOutcome> {
  const { isNative, isEmbeddedFrame, webBluetooth, plugin } = getRuntimeContext(deps);

  if (isNative) {
    try {
      const res = await plugin.listPairedDevices();
      const devices = Array.isArray(res?.devices) ? res.devices : [];
      if (devices.length === 0) {
        return {
          devices: [],
          tone: 'info',
          message: 'لم يتم العثور على طابعات مقترنة حالياً. اضغط «فتح إعدادات اقتران Bluetooth» لاقتران الطابعة أولاً ثم أعد البحث.',
        };
      }
      return {
        devices,
        tone: 'success',
        message: `تم العثور على ${devices.length} جهاز مقترن. اضغط على اسم الطابعة أدناه لتأكيد الربط.`,
      };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error || '');
      const permissionDenied = raw.toLowerCase().includes('permission') && raw.toLowerCase().includes('denied');
      return {
        devices: [],
        tone: 'error',
        permissionDenied,
        message: translateBluetoothError(error),
      };
    }
  }

  if (webBluetooth && !isEmbeddedFrame) {
    try {
      const collected = new Map<string, PairedBluetoothDevice>();

      if (typeof webBluetooth.getDevices === 'function') {
        const known = await webBluetooth.getDevices();
        for (const item of known || []) {
          if (!item?.id) continue;
          collected.set(item.id, {
            name: item.name?.trim() || `طابعة Bluetooth (${item.id.slice(0, 8)})`,
            address: item.id,
            transport: 'ble',
          });
        }
      }

      if (typeof webBluetooth.requestDevice === 'function') {
        const picked = await webBluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: BLE_THERMAL_PRINTER_SERVICES,
        });
        if (picked?.id) {
          collected.set(picked.id, {
            name: picked.name?.trim() || `طابعة Bluetooth (${picked.id.slice(0, 8)})`,
            address: picked.id,
            transport: 'ble',
          });
        }
      }

      const devices = Array.from(collected.values());
      if (devices.length === 0) {
        return {
          devices: [],
          tone: 'info',
          message: 'لم يتم اختيار أي طابعة. تأكد من تشغيل الطابعة واقترابها ثم حاول مجدداً.',
        };
      }
      return {
        devices,
        tone: 'success',
        message: `تم العثور على ${devices.length} طابعة/جهاز عبر المتصفح. اضغط على اسم الطابعة أدناه لحفظ الربط.`,
      };
    } catch (error) {
      return {
        devices: [],
        tone: 'info',
        message: translateBluetoothError(error),
      };
    }
  }

  return {
    devices: [],
    tone: 'info',
    message: 'البحث التلقائي عن الطابعات المقترنة يعمل داخل تطبيق Android المثبت على الهاتف أو في متصفح Chrome على جهاز يدعم البلوتوث.',
  };
}

export async function connectBluetoothPrinterAction(
  device: PairedBluetoothDevice,
  deps?: BluetoothActionDeps,
): Promise<{ connected: boolean; device: PairedBluetoothDevice; message: string }> {
  const { isNative, webBluetooth, plugin } = getRuntimeContext(deps);

  if (isNative) {
    const connected = await plugin.connect({ address: device.address });
    return {
      connected: true,
      device: {
        name: connected?.name || device.name,
        address: connected?.address || device.address,
        transport: 'classic',
      },
      message: `تم الاتصال بالطابعة ${connected?.name || device.name} بنجاح.`,
    };
  }

  if (device.transport === 'ble' && webBluetooth?.getDevices) {
    const list = await webBluetooth.getDevices();
    const match = list.find((d) => d.id === device.address);
    if (match?.gatt?.connect && !match.gatt.connected) {
      await match.gatt.connect();
    }
  }

  return {
    connected: true,
    device,
    message: `تم ربط الطابعة ${device.name} بنجاح.`,
  };
}
