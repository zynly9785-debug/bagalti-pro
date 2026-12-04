import { Capacitor } from '@capacitor/core';
import { registerPlugin } from '@capacitor/core';

export type PairedBluetoothDevice = {
  name: string;
  address: string;
  source?: 'native' | 'web-bluetooth' | 'saved';
  isLikelyPrinter?: boolean;
};

export type BluetoothSettingsResult = {
  opened: boolean;
  mode: 'native' | 'web-bluetooth' | 'fallback';
  message: string;
  pairedDevice?: PairedBluetoothDevice;
};

export type BluetoothPrinterDiagnostics = {
  isNative: boolean;
  nativePluginAvailable: boolean;
  webBluetoothSupported: boolean;
};

type BluetoothPrinterPlugin = {
  openBluetoothSettings(): Promise<void>;
  listPairedDevices(): Promise<{ devices: PairedBluetoothDevice[] }>;
  connect(options: { address: string }): Promise<PairedBluetoothDevice>;
  print(options: { text: string }): Promise<void>;
  disconnect(): Promise<void>;
};

interface WebBluetoothCharacteristicLike {
  properties?: { write?: boolean; writeWithoutResponse?: boolean };
  writeValueWithResponse?: (data: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
  writeValue?: (data: BufferSource) => Promise<void>;
}

interface WebBluetoothServiceLike {
  getCharacteristics?: () => Promise<WebBluetoothCharacteristicLike[]>;
}

interface WebBluetoothServerLike {
  connected?: boolean;
  connect: () => Promise<WebBluetoothServerLike>;
  disconnect?: () => void;
  getPrimaryServices?: () => Promise<WebBluetoothServiceLike[]>;
}

interface WebBluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: WebBluetoothServerLike;
}

interface NavigatorWithBluetooth {
  bluetooth?: {
    requestDevice?: (options: {
      acceptAllDevices?: boolean;
      optionalServices?: string[];
    }) => Promise<WebBluetoothDeviceLike>;
    getDevices?: () => Promise<WebBluetoothDeviceLike[]>;
  };
}

const bluetoothPrinter = registerPlugin<BluetoothPrinterPlugin>('BluetoothPrinter');

const SAVED_PRINTERS_STORAGE_KEY = 'baqalaty_paired_bt_printers_v1';

const THERMAL_PRINTER_GATT_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
];

const webDevicesByAddress = new Map<string, WebBluetoothDeviceLike>();
let activeWebServer: WebBluetoothServerLike | null = null;
let activeWebCharacteristic: WebBluetoothCharacteristicLike | null = null;

export function normalizeBluetoothAddress(raw: string): string {
  const cleaned = (raw || '').trim();
  if (!cleaned) return '';
  if (/^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/.test(cleaned)) {
    return cleaned.replace(/-/g, ':').toUpperCase();
  }
  return cleaned;
}

export function isLikelyThermalPrinterName(name: string): boolean {
  const text = (name || '').trim();
  if (!text) return false;
  return /printer|thermal|pos|xp-?|mpt-?|rpp|bixolon|epson|star|rongta|gprinter|munbyn|zj-?|pt-?|58mm|80mm|hprt|sewoo|milestone|طابعة/i.test(
    text,
  );
}

export function mergePairedBluetoothDevices(
  ...lists: PairedBluetoothDevice[][]
): PairedBluetoothDevice[] {
  const byAddress = new Map<string, PairedBluetoothDevice>();

  for (const list of lists) {
    for (const item of list) {
      const address = normalizeBluetoothAddress(item?.address || '');
      if (!address) continue;
      const cleanName = (item?.name || '').trim() || `جهاز بلوتوث (${address})`;
      const existing = byAddress.get(address);
      const isLikelyPrinter =
        item.isLikelyPrinter ?? existing?.isLikelyPrinter ?? isLikelyThermalPrinterName(cleanName);

      if (!existing) {
        byAddress.set(address, {
          name: cleanName,
          address,
          source: item.source,
          isLikelyPrinter,
        });
      } else {
        byAddress.set(address, {
          name: existing.name.startsWith('جهاز بلوتوث') ? cleanName : existing.name,
          address,
          source: item.source === 'native' || item.source === 'web-bluetooth' ? item.source : existing.source,
          isLikelyPrinter,
        });
      }
    }
  }

  return Array.from(byAddress.values()).sort((a, b) => {
    const aLikely = a.isLikelyPrinter ? 1 : 0;
    const bLikely = b.isLikelyPrinter ? 1 : 0;
    if (aLikely !== bLikely) return bLikely - aLikely;
    return a.name.localeCompare(b.name, 'ar');
  });
}

export function translateBluetoothErrorToArabic(error: unknown): string {
  const raw = error instanceof Error ? `${error.name} ${error.message}` : String(error || '');
  if (/NotAllowed|Permission|BLUETOOTH_CONNECT|BLUETOOTH_SCAN|denied|SecurityError/i.test(raw)) {
    return 'صلاحية البلوتوث أو الوصول للأجهزة القريبة مرفوضة. فعّل إذن البلوتوث من إعدادات التطبيق ثم أعد المحاولة.';
  }
  if (/User cancelled|NotFoundError|AbortError|cancelled/i.test(raw)) {
    return 'تم إلغاء نافذة اختيار جهاز البلوتوث دون تحديد طابعة.';
  }
  if (/disabled|turned off|Bluetooth adapter|off/i.test(raw)) {
    return 'البلوتوث مغلق حالياً. شغّل البلوتوث على الجهاز ثم أعد المحاولة.';
  }
  if (/not implemented|UNIMPLEMENTED|unavailable/i.test(raw)) {
    return 'وحدة البلوتوث الأصلية غير متاحة في هذه البيئة. تأكد من الاقتران من إعدادات النظام أو استخدم الطباعة/PDF.';
  }
  if (/GATT|socket|connect|timeout|NetworkError|failed/i.test(raw)) {
    return 'تعذر الاتصال بالطابعة. تأكد من تشغيل الطابعة الحرارية واقترابها من الجهاز ثم أعد المحاولة.';
  }
  return error instanceof Error && error.message.trim()
    ? error.message
    : 'حدث خطأ غير متوقع أثناء التعامل مع البلوتوث.';
}

export function isNativeBluetoothPluginAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('BluetoothPrinter');
  } catch {
    return false;
  }
}

export function isWebBluetoothSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  const bt = (navigator as unknown as NavigatorWithBluetooth).bluetooth;
  return Boolean(bt && typeof bt.requestDevice === 'function');
}

export function getBluetoothDiagnostics(): BluetoothPrinterDiagnostics {
  let isNative = false;
  try {
    isNative = Capacitor.isNativePlatform();
  } catch {
    isNative = false;
  }
  return {
    isNative,
    nativePluginAvailable: isNativeBluetoothPluginAvailable(),
    webBluetoothSupported: isWebBluetoothSupported(),
  };
}

export function getSavedBluetoothPrinters(): PairedBluetoothDevice[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SAVED_PRINTERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return mergePairedBluetoothDevices(
      parsed.filter((d): d is PairedBluetoothDevice => Boolean(d && typeof d.address === 'string')),
    );
  } catch {
    return [];
  }
}

export function saveBluetoothPrinterRecord(device: PairedBluetoothDevice): PairedBluetoothDevice[] {
  const merged = mergePairedBluetoothDevices(getSavedBluetoothPrinters(), [
    { ...device, source: device.source || 'saved' },
  ]);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(SAVED_PRINTERS_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // Ignore quota errors
    }
  }
  return merged;
}

export function removeSavedBluetoothPrinterRecord(address: string): PairedBluetoothDevice[] {
  const target = normalizeBluetoothAddress(address);
  const remaining = getSavedBluetoothPrinters().filter(
    (d) => normalizeBluetoothAddress(d.address) !== target,
  );
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(SAVED_PRINTERS_STORAGE_KEY, JSON.stringify(remaining));
    } catch {
      // Ignore quota errors
    }
  }
  return remaining;
}

async function queryAuthorizedWebDevices(): Promise<PairedBluetoothDevice[]> {
  if (typeof navigator === 'undefined') return [];
  const bt = (navigator as unknown as NavigatorWithBluetooth).bluetooth;
  if (!bt || typeof bt.getDevices !== 'function') return [];
  try {
    const devices = await bt.getDevices();
    return devices
      .filter((d) => Boolean(d && d.id))
      .map((d) => {
        const address = normalizeBluetoothAddress(d.id);
        webDevicesByAddress.set(address, d);
        return {
          name: (d.name || '').trim() || `جهاز بلوتوث (${address.slice(0, 8)})`,
          address,
          source: 'web-bluetooth' as const,
        };
      });
  } catch {
    return [];
  }
}

export async function openBluetoothSettings(): Promise<BluetoothSettingsResult> {
  if (isNativeBluetoothPluginAvailable()) {
    try {
      await bluetoothPrinter.openBluetoothSettings();
      return {
        opened: true,
        mode: 'native',
        message: 'تم فتح إعدادات البلوتوث في الهاتف. اقترن بالطابعة ثم ارجع واضغط «البحث عن الطابعات المقترنة».',
      };
    } catch (error) {
      throw new Error(translateBluetoothErrorToArabic(error));
    }
  }

  if (isWebBluetoothSupported()) {
    const bt = (navigator as unknown as NavigatorWithBluetooth).bluetooth!;
    try {
      const selected = await bt.requestDevice!({
        acceptAllDevices: true,
        optionalServices: THERMAL_PRINTER_GATT_SERVICES,
      });
      const address = normalizeBluetoothAddress(selected.id);
      const pairedDevice: PairedBluetoothDevice = {
        name: (selected.name || '').trim() || `طابعة بلوتوث (${address.slice(0, 8)})`,
        address,
        source: 'web-bluetooth',
        isLikelyPrinter: isLikelyThermalPrinterName(selected.name || '') || true,
      };
      webDevicesByAddress.set(address, selected);
      saveBluetoothPrinterRecord(pairedDevice);
      return {
        opened: true,
        mode: 'web-bluetooth',
        pairedDevice,
        message: `تم اقتران الجهاز «${pairedDevice.name}» وإضافته لقائمة الطابعات.`,
      };
    } catch (error) {
      const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error || '');
      if (/NotFoundError|AbortError|cancelled/i.test(msg)) {
        return {
          opened: false,
          mode: 'web-bluetooth',
          message: 'تم إغلاق نافذة البلوتوث دون اختيار طابعة. تأكد من تشغيل الطابعة واقترابها ثم حاول مرة أخرى.',
        };
      }
      if (/SecurityError|permissions policy|disallowed/i.test(msg)) {
        return {
          opened: false,
          mode: 'fallback',
          message:
            'المتصفح الحالي يقيّد نافذة البلوتوث داخل الإطار المضمّن. اقترن بالطابعة من إعدادات البلوتوث في جهازك أو أضفها يدوياً أدناه.',
        };
      }
      throw new Error(translateBluetoothErrorToArabic(error));
    }
  }

  const diagnostics = getBluetoothDiagnostics();
  if (diagnostics.isNative) {
    return {
      opened: false,
      mode: 'fallback',
      message:
        'افتح إعدادات البلوتوث في هاتف Android يدوياً واقترن بالطابعة (رمز PIN غالباً 0000 أو 1234)، ثم ارجع واضغط «البحث عن الطابعات المقترنة» أو أضفها يدوياً.',
    };
  }

  return {
    opened: false,
    mode: 'fallback',
    message:
      'هذا المتصفح لا يدعم Web Bluetooth لفتح نافذة الاقتران مباشرة؛ اقترن بالطابعة من إعدادات البلوتوث في الجهاز أو أضف بيانات الطابعة يدوياً أدناه.',
  };
}

export async function listPairedBluetoothPrinters(): Promise<PairedBluetoothDevice[]> {
  if (isNativeBluetoothPluginAvailable()) {
    try {
      const res = await bluetoothPrinter.listPairedDevices();
      const nativeDevices = (res?.devices || []).map((d) => ({
        ...d,
        source: 'native' as const,
      }));
      const webDevices = await queryAuthorizedWebDevices();
      return mergePairedBluetoothDevices(nativeDevices, webDevices, getSavedBluetoothPrinters());
    } catch (error) {
      throw new Error(translateBluetoothErrorToArabic(error));
    }
  }

  const webDevices = await queryAuthorizedWebDevices();
  const savedDevices = getSavedBluetoothPrinters();
  return mergePairedBluetoothDevices(webDevices, savedDevices);
}

async function connectWebBluetoothDevice(device: WebBluetoothDeviceLike): Promise<void> {
  if (!device.gatt) return;
  const server = await device.gatt.connect();
  activeWebServer = server;
  activeWebCharacteristic = null;
  if (typeof server.getPrimaryServices === 'function') {
    const services = await server.getPrimaryServices();
    for (const service of services) {
      if (typeof service.getCharacteristics !== 'function') continue;
      const chars = await service.getCharacteristics();
      const writable = chars.find(
        (c) => Boolean(c.properties?.writeWithoutResponse || c.properties?.write),
      );
      if (writable) {
        activeWebCharacteristic = writable;
        break;
      }
    }
  }
}

export async function connectBluetoothPrinter(
  address: string,
  fallbackName?: string,
): Promise<PairedBluetoothDevice> {
  const normalized = normalizeBluetoothAddress(address);
  if (!normalized) {
    throw new Error('عنوان الطابعة غير صالح.');
  }

  if (isNativeBluetoothPluginAvailable()) {
    try {
      const connected = await bluetoothPrinter.connect({ address: normalized });
      const record: PairedBluetoothDevice = {
        name: (connected?.name || fallbackName || '').trim() || `طابعة (${normalized})`,
        address: normalizeBluetoothAddress(connected?.address || normalized),
        source: 'native',
      };
      saveBluetoothPrinterRecord(record);
      return record;
    } catch (error) {
      throw new Error(translateBluetoothErrorToArabic(error));
    }
  }

  const webDevice = webDevicesByAddress.get(normalized);
  if (webDevice) {
    try {
      await connectWebBluetoothDevice(webDevice);
    } catch (error) {
      throw new Error(translateBluetoothErrorToArabic(error));
    }
    const record: PairedBluetoothDevice = {
      name: (webDevice.name || fallbackName || '').trim() || `طابعة بلوتوث (${normalized.slice(0, 8)})`,
      address: normalized,
      source: 'web-bluetooth',
    };
    saveBluetoothPrinterRecord(record);
    return record;
  }

  const existing = getSavedBluetoothPrinters().find(
    (d) => normalizeBluetoothAddress(d.address) === normalized,
  );
  const record: PairedBluetoothDevice = existing || {
    name: (fallbackName || '').trim() || `طابعة (${normalized})`,
    address: normalized,
    source: 'saved',
  };
  saveBluetoothPrinterRecord(record);
  return record;
}

export async function printBluetoothReceipt(text: string): Promise<void> {
  if (isNativeBluetoothPluginAvailable()) {
    try {
      await bluetoothPrinter.print({ text });
      return;
    } catch (error) {
      throw new Error(translateBluetoothErrorToArabic(error));
    }
  }

  if (activeWebCharacteristic) {
    const encoder = new TextEncoder();
    const escInit = new Uint8Array([0x1b, 0x40]);
    const body = encoder.encode(`${text}\n\n\n`);
    const payload = new Uint8Array(escInit.length + body.length);
    payload.set(escInit, 0);
    payload.set(body, escInit.length);

    const chunkSize = 20;
    for (let offset = 0; offset < payload.length; offset += chunkSize) {
      const chunk = payload.slice(offset, offset + chunkSize);
      if (activeWebCharacteristic.properties?.writeWithoutResponse && activeWebCharacteristic.writeValueWithoutResponse) {
        await activeWebCharacteristic.writeValueWithoutResponse(chunk);
      } else if (activeWebCharacteristic.writeValueWithResponse) {
        await activeWebCharacteristic.writeValueWithResponse(chunk);
      } else if (activeWebCharacteristic.writeValue) {
        await activeWebCharacteristic.writeValue(chunk);
      }
    }
    return;
  }

  throw new Error(
    'الطابعة الحرارية مربوطة كملف تعريف محلي فقط في المتصفح؛ استخدم زر «طباعة / PDF» أو شغّل التطبيق على هاتف Android للطباعة المباشرة عبر البلوتوث.',
  );
}

export async function disconnectBluetoothPrinter(): Promise<void> {
  if (isNativeBluetoothPluginAvailable()) {
    try {
      await bluetoothPrinter.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    return;
  }
  try {
    activeWebServer?.disconnect?.();
  } catch {
    // Ignore disconnect errors
  }
  activeWebServer = null;
  activeWebCharacteristic = null;
}

export async function printReceiptOverBluetooth(address: string, text: string): Promise<void> {
  await connectBluetoothPrinter(address);
  try {
    await printBluetoothReceipt(text);
  } finally {
    await disconnectBluetoothPrinter();
  }
}
