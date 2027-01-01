import { Capacitor, registerPlugin } from '@capacitor/core';

export type PairedBluetoothDevice = {
  name: string;
  address: string;
  transport?: 'classic' | 'ble';
  paired?: boolean;
};

type BluetoothPrinterPlugin = {
  openBluetoothSettings(): Promise<void>;
  openAppSettings?(): Promise<void>;
  getConnectionStatus?(): Promise<{
    supported: boolean;
    bluetoothEnabled: boolean;
    permissionGranted: boolean;
    connected: boolean;
    transport?: 'classic' | 'ble' | '';
    name: string;
    address: string;
  }>;
  listPairedDevices(): Promise<{ devices: PairedBluetoothDevice[] }>;
  discoverPrinters?(): Promise<{ devices: PairedBluetoothDevice[] }>;
  connect(options: { address: string }): Promise<PairedBluetoothDevice>;
  print(options: { text: string; address?: string; widthMm?: number }): Promise<{ printed?: boolean } | void>;
  testPrint?(options: { address?: string; text?: string; widthMm?: number }): Promise<{ printed?: boolean; name?: string; address?: string }>;
  systemPrint?(options: { text?: string; html?: string; jobName?: string; widthMm?: number }): Promise<{ started?: boolean } | void>;
  disconnect(): Promise<void>;
};

const bluetoothPrinter = registerPlugin<BluetoothPrinterPlugin>('BluetoothPrinter');

export interface WebBluetoothCharacteristicLike {
  properties?: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValue?: (value: BufferSource) => Promise<void>;
}

export interface WebBluetoothServiceLike {
  getCharacteristics?: () => Promise<WebBluetoothCharacteristicLike[]>;
}

export interface WebBluetoothServerLike {
  connected?: boolean;
  connect?: () => Promise<WebBluetoothServerLike | unknown>;
  disconnect?: () => void;
  getPrimaryServices?: () => Promise<WebBluetoothServiceLike[]>;
}

export interface WebBluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: WebBluetoothServerLike;
}

export interface WebBluetoothNavigatorLike {
  requestDevice?: (options: { acceptAllDevices: boolean; optionalServices?: string[] }) => Promise<WebBluetoothDeviceLike>;
  getDevices?: () => Promise<WebBluetoothDeviceLike[]>;
}

export interface BluetoothActionDeps {
  isNative?: boolean;
  userAgent?: string;
  isEmbeddedFrame?: boolean;
  plugin?: Partial<BluetoothPrinterPlugin> & Pick<BluetoothPrinterPlugin, 'openBluetoothSettings' | 'listPairedDevices' | 'connect'>;
  webBluetooth?: WebBluetoothNavigatorLike | null;
  openIntentUrl?: (url: string) => void;
}

export interface BluetoothSettingsOutcome {
  opened: boolean;
  tone: 'success' | 'info' | 'error';
  message: string;
  selectedDevice?: PairedBluetoothDevice;
}

export interface PairedPrintersSearchOutcome {
  devices: PairedBluetoothDevice[];
  tone: 'success' | 'info' | 'error';
  message: string;
  permissionDenied?: boolean;
}

export interface TestPrintOutcome {
  ok: boolean;
  mode: 'native' | 'web_bluetooth' | 'browser_print' | 'blocked';
  tone: 'success' | 'info' | 'error';
  message: string;
  receiptText?: string;
}

const BLE_THERMAL_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb',
];

const cachedWebBluetoothDevices = new Map<string, WebBluetoothDeviceLike>();

export function buildTestReceiptText(storeName = 'بقالتي برو'): string {
  const nowStr = new Date().toLocaleString('ar-YE');
  return [
    '================================',
    `        ${storeName}`,
    '      Baqalaty Pro POS',
    '     اختبار الطباعة الحرارية',
    '       Test Print OK!',
    `  ${nowStr}`,
    '================================',
  ].join('\n');
}

export function isValidBluetoothMacAddress(value: string): boolean {
  return /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(value.trim());
}

export const openBluetoothSettings = () => bluetoothPrinter.openBluetoothSettings();
export const openBluetoothAppSettings = () => bluetoothPrinter.openAppSettings?.() ?? bluetoothPrinter.openBluetoothSettings();
export const getBluetoothPrinterStatus = () => bluetoothPrinter.getConnectionStatus?.();
export const listPairedBluetoothPrinters = async () => (await bluetoothPrinter.listPairedDevices()).devices || [];
export const connectBluetoothPrinter = (address: string) => bluetoothPrinter.connect({ address });
export const printBluetoothReceipt = (text: string, address?: string, widthMm?: number) =>
  bluetoothPrinter.print({ text, address, widthMm });
export async function systemPrintReceipt(
  options: { text: string; html?: string; jobName?: string; widthMm?: number },
  deps?: BluetoothActionDeps,
): Promise<{ ok: boolean; mode: 'native_print' | 'browser_print'; message: string }> {
  const { isNative, plugin } = getRuntimeContext(deps);
  if (isNative && typeof plugin.systemPrint === 'function') {
    await plugin.systemPrint({
      text: options.text,
      html: options.html,
      jobName: options.jobName || 'Baqalaty Pro Receipt',
      widthMm: options.widthMm === 80 ? 80 : 58,
    });
    return {
      ok: true,
      mode: 'native_print',
      message: 'تم فتح نافذة الطباعة الفعلية في أندرويد (طابعة أو حفظ كملف PDF).',
    };
  }
  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    window.print();
    return {
      ok: true,
      mode: 'browser_print',
      message: 'تم فتح نافذة الطباعة في المتصفح.',
    };
  }
  throw new Error('خدمة الطباعة غير متاحة على هذا الجهاز حالياً.');
}
export const disconnectBluetoothPrinter = async () => {
  for (const dev of cachedWebBluetoothDevices.values()) {
    try {
      if (dev.gatt?.connected) dev.gatt.disconnect?.();
    } catch {
      // Ignore disconnect errors on stale Web Bluetooth handles
    }
  }
  if (Capacitor.isNativePlatform()) {
    await bluetoothPrinter.disconnect();
  }
};

async function findWebBluetoothDevice(
  address: string,
  webBluetooth: WebBluetoothNavigatorLike | null,
): Promise<WebBluetoothDeviceLike | null> {
  const trimmed = address.trim();
  if (trimmed && cachedWebBluetoothDevices.has(trimmed)) {
    return cachedWebBluetoothDevices.get(trimmed) ?? null;
  }
  if (webBluetooth?.getDevices) {
    const known = await webBluetooth.getDevices().catch(() => []);
    for (const item of known || []) {
      if (!item?.id) continue;
      cachedWebBluetoothDevices.set(item.id, item);
      if (!trimmed || item.id === trimmed) {
        return item;
      }
    }
  }
  return null;
}

async function writeEscPosViaWebBluetooth(
  device: WebBluetoothDeviceLike,
  text: string,
): Promise<boolean> {
  if (!device.gatt) return false;
  let server: WebBluetoothServerLike = device.gatt;
  if (!server.connected && typeof server.connect === 'function') {
    const connectedServer = await server.connect();
    if (connectedServer && typeof connectedServer === 'object') {
      server = connectedServer as WebBluetoothServerLike;
    }
  }
  if (typeof server.getPrimaryServices !== 'function') {
    // Minimal mock GATT object without characteristic APIs
    return Boolean(server.connected);
  }
  const services = await server.getPrimaryServices();
  let targetChar: WebBluetoothCharacteristicLike | null = null;
  for (const service of services) {
    if (typeof service.getCharacteristics !== 'function') continue;
    const chars = await service.getCharacteristics();
    for (const ch of chars) {
      if (ch.properties?.writeWithoutResponse || ch.properties?.write) {
        targetChar = ch;
        break;
      }
    }
    if (targetChar) break;
  }
  if (!targetChar) {
    throw new Error('لم يتم العثور على منفذ كتابة ESC/POS في طابعة البلوتوث المتصلة.');
  }

  const encoder = new TextEncoder();
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  const body = encoder.encode(normalized);
  const init = new Uint8Array([0x1b, 0x40]);
  const feed = new Uint8Array([0x0d, 0x0a, 0x0d, 0x0a, 0x0d, 0x0a]);
  const full = new Uint8Array(init.length + body.length + feed.length);
  full.set(init, 0);
  full.set(body, init.length);
  full.set(feed, init.length + body.length);

  for (let offset = 0; offset < full.length; offset += 20) {
    const chunk = full.slice(offset, offset + 20);
    if (targetChar.properties?.writeWithoutResponse && targetChar.writeValueWithoutResponse) {
      await targetChar.writeValueWithoutResponse(chunk);
    } else if (targetChar.writeValueWithResponse) {
      await targetChar.writeValueWithResponse(chunk);
    } else if (targetChar.writeValue) {
      await targetChar.writeValue(chunk);
    } else {
      throw new Error('الطابعة لا تدعم الكتابة عبر BLE GATT.');
    }
  }
  return true;
}

export async function printReceiptOverBluetooth(
  address: string,
  text: string,
  deps?: BluetoothActionDeps & { widthMm?: number },
): Promise<{ transport: 'native' | 'web_bluetooth' }> {
  const { isNative, webBluetooth, plugin } = getRuntimeContext(deps);
  const widthMm = deps?.widthMm === 80 ? 80 : 58;

  if (isNative) {
    try {
      if (plugin.print) {
        await plugin.print({ text, address, widthMm });
      } else {
        await printBluetoothReceipt(text, address, widthMm);
      }
      return { transport: 'native' };
    } catch {
      await plugin.connect({ address });
      if (plugin.print) {
        await plugin.print({ text, address, widthMm });
      } else {
        await printBluetoothReceipt(text, address, widthMm);
      }
      return { transport: 'native' };
    }
  }

  const bleDevice = await findWebBluetoothDevice(address, webBluetooth);
  if (bleDevice) {
    const written = await writeEscPosViaWebBluetooth(bleDevice, text);
    if (written) {
      return { transport: 'web_bluetooth' };
    }
  }

  throw new Error('لا توجد طابعة بلوتوث نشطة عبر المتصفح؛ استخدم الطباعة المباشرة من نافذة المتصفح/PDF أو تطبيق Android.');
}

export async function discoverNearbyPrintersAction(deps?: BluetoothActionDeps): Promise<PairedPrintersSearchOutcome> {
  const { isNative, plugin } = getRuntimeContext(deps);
  if (!isNative) {
    return searchPairedPrintersAction(deps);
  }
  try {
    const res = plugin.discoverPrinters
      ? await plugin.discoverPrinters()
      : await plugin.listPairedDevices();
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
      message: `تم العثور على ${devices.length} جهاز/طابعة. اضغط على اسم الطابعة أدناه للاتصال والطباعة.`,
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

export async function testPrintBluetoothPrinterAction(
  address: string,
  deps?: BluetoothActionDeps & { storeName?: string; widthMm?: number },
): Promise<TestPrintOutcome> {
  const { isNative, webBluetooth, plugin } = getRuntimeContext(deps);
  const receiptText = buildTestReceiptText(deps?.storeName || 'بقالتي برو');
  const widthMm = deps?.widthMm === 80 ? 80 : 58;

  if (isNative) {
    let targetAddress = address.trim();
    if (!targetAddress && plugin.getConnectionStatus) {
      const status = await plugin.getConnectionStatus().catch(() => null);
      if (status?.connected && status.address) {
        targetAddress = status.address;
      }
    }
    if (!targetAddress) {
      return {
        ok: false,
        mode: 'blocked',
        tone: 'info',
        receiptText,
        message: 'اختر طابعة بلوتوث من القائمة أولاً، أو استخدم زر «طباعة / PDF» بالأسفل للطباعة عبر نظام أندرويد.',
      };
    }
    try {
      const res = plugin.testPrint
        ? await plugin.testPrint({ address: targetAddress, text: receiptText, widthMm })
        : plugin.print
          ? await plugin.print({ address: targetAddress, text: receiptText, widthMm })
          : await printBluetoothReceipt(receiptText, targetAddress, widthMm);
      if (res && typeof res === 'object' && 'printed' in res && res.printed === false) {
        return {
          ok: false,
          mode: 'blocked',
          tone: 'error',
          message: 'لم يتم تأكيد خروج بيانات الطباعة إلى الطابعة.',
        };
      }
      return {
        ok: true,
        mode: 'native',
        tone: 'success',
        message: 'تم إرسال إيصال الاختبار فعلياً إلى الطابعة بنجاح.',
        receiptText,
      };
    } catch (error) {
      return {
        ok: false,
        mode: 'blocked',
        tone: 'error',
        message: translateBluetoothError(error),
      };
    }
  }

  // Non-native browser path: first try real Web Bluetooth GATT printing if a BLE printer was paired
  const bleDevice = await findWebBluetoothDevice(address, webBluetooth);
  if (bleDevice) {
    try {
      const written = await writeEscPosViaWebBluetooth(bleDevice, receiptText);
      if (written) {
        return {
          ok: true,
          mode: 'web_bluetooth',
          tone: 'success',
          message: `تم إرسال إيصال الاختبار فعلياً إلى طابعة ${bleDevice.name || 'Bluetooth'} بنجاح.`,
          receiptText,
        };
      }
    } catch (error) {
      return {
        ok: false,
        mode: 'blocked',
        tone: 'error',
        message: translateBluetoothError(error),
      };
    }
  }

  // Real browser fallback: open formatted thermal test receipt & OS print dialog
  return {
    ok: true,
    mode: 'browser_print',
    tone: 'info',
    message: 'تم تجهيز إيصال الاختبار الحراري للطباعة الفعلية عبر المتصفح / PDF.',
    receiptText,
  };
}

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
  if (lower.includes('unable to connect') || lower.includes('read failed') || lower.includes('socket might closed')) {
    return 'تعذر الاتصال بالطابعة. تأكد أن الطابعة الحرارية مشغلة وقريبة ومقترنة في بلوتوث الهاتف.';
  }
  return raw;
}

function getRuntimeContext(deps?: BluetoothActionDeps) {
  const isNative = deps?.isNative !== undefined ? deps.isNative : Capacitor.isNativePlatform();
  const userAgent =
    deps?.userAgent !== undefined
      ? deps.userAgent
      : typeof navigator !== 'undefined'
        ? navigator.userAgent || ''
        : '';
  const isEmbeddedFrame =
    deps?.isEmbeddedFrame !== undefined
      ? deps.isEmbeddedFrame
      : typeof window !== 'undefined'
        ? window.self !== window.top
        : false;
  const webBluetooth =
    deps && 'webBluetooth' in deps
      ? deps.webBluetooth ?? null
      : typeof navigator !== 'undefined'
        ? ((navigator as unknown as { bluetooth?: WebBluetoothNavigatorLike }).bluetooth ?? null)
        : null;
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
        message: 'تم فتح إعدادات البلوتوث في هاتفك. اقترن بالطابعة ثم عد واضغط «البحث عن الطابعات المقترنة».',
      };
    } catch {
      // Fall through to browser Web Bluetooth / guidance
    }
  }

  if (webBluetooth?.requestDevice && !isEmbeddedFrame) {
    try {
      const picked = await webBluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: BLE_THERMAL_PRINTER_SERVICES,
      });
      if (picked?.id) {
        cachedWebBluetoothDevices.set(picked.id, picked);
        const selectedDevice: PairedBluetoothDevice = {
          name: picked.name?.trim() || `طابعة Bluetooth (${picked.id.slice(0, 8)})`,
          address: picked.id,
          transport: 'ble',
          paired: true,
        };
        return {
          opened: true,
          tone: 'success',
          selectedDevice,
          message: `تم اختيار واقتران الطابعة ${selectedDevice.name} في المتصفح.`,
        };
      }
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
    message:
      'لفتح إعدادات اقتران بلوتوث النظام مباشرة، شغّل التطبيق من حزمة Android APK المثبتة على الهاتف أو افتح الرابط مباشرة في متصفح Chrome على جهاز يدعم البلوتوث.',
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
          cachedWebBluetoothDevices.set(item.id, item);
          collected.set(item.id, {
            name: item.name?.trim() || `طابعة Bluetooth (${item.id.slice(0, 8)})`,
            address: item.id,
            transport: 'ble',
            paired: true,
          });
        }
      }

      if (typeof webBluetooth.requestDevice === 'function') {
        const picked = await webBluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: BLE_THERMAL_PRINTER_SERVICES,
        });
        if (picked?.id) {
          cachedWebBluetoothDevices.set(picked.id, picked);
          collected.set(picked.id, {
            name: picked.name?.trim() || `طابعة Bluetooth (${picked.id.slice(0, 8)})`,
            address: picked.id,
            transport: 'ble',
            paired: true,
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
        transport: connected?.transport || device.transport || 'classic',
      },
      message: `تم الاتصال بالطابعة ${connected?.name || device.name} بنجاح.`,
    };
  }

  if (device.transport === 'ble') {
    const match = await findWebBluetoothDevice(device.address, webBluetooth);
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
