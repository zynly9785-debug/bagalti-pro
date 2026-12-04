import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getBluetoothDiagnostics,
  isLikelyThermalPrinterName,
  listPairedBluetoothPrinters,
  mergePairedBluetoothDevices,
  normalizeBluetoothAddress,
  openBluetoothSettings,
  removeSavedBluetoothPrinterRecord,
  saveBluetoothPrinterRecord,
  translateBluetoothErrorToArabic,
} from './bluetoothPrinter.ts';

test('normalizeBluetoothAddress standardizes MAC casing and separators', () => {
  assert.equal(normalizeBluetoothAddress(' aa-bb-cc-11-22-33 '), 'AA:BB:CC:11:22:33');
  assert.equal(normalizeBluetoothAddress('00:11:22:aa:bb:cc'), '00:11:22:AA:BB:CC');
  assert.equal(normalizeBluetoothAddress('  web-device-id-1  '), 'web-device-id-1');
  assert.equal(normalizeBluetoothAddress('   '), '');
});

test('isLikelyThermalPrinterName identifies common thermal POS printer names', () => {
  assert.equal(isLikelyThermalPrinterName('XP-58H'), true);
  assert.equal(isLikelyThermalPrinterName('RPP-02N Thermal Printer'), true);
  assert.equal(isLikelyThermalPrinterName('MTP-2 POS'), true);
  assert.equal(isLikelyThermalPrinterName('Samsung Galaxy Buds'), false);
});

test('mergePairedBluetoothDevices deduplicates by MAC address and prioritizes printers', () => {
  const merged = mergePairedBluetoothDevices(
    [
      { name: 'JBL Speaker', address: '11:22:33:44:55:66', source: 'native' },
      { name: 'XP-58 Printer', address: 'aa:bb:cc:dd:ee:ff', source: 'saved' },
    ],
    [
      { name: 'XP-58 Printer', address: 'AA-BB-CC-DD-EE-FF', source: 'native' },
    ],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].address, 'AA:BB:CC:DD:EE:FF');
  assert.equal(merged[0].isLikelyPrinter, true);
  assert.equal(merged[0].source, 'native');
  assert.equal(merged[1].name, 'JBL Speaker');
});

test('translateBluetoothErrorToArabic produces clear Arabic guidance for common errors', () => {
  assert.match(translateBluetoothErrorToArabic(new Error('SecurityError: BLUETOOTH_CONNECT denied')), /صلاحية البلوتوث/);
  assert.match(translateBluetoothErrorToArabic(new Error('Bluetooth adapter is turned off')), /البلوتوث مغلق/);
  assert.match(translateBluetoothErrorToArabic(new Error('NotFoundError: User cancelled the requestDevice() chooser')), /إلغاء/);
  assert.match(translateBluetoothErrorToArabic(new Error('"BluetoothPrinter" plugin is not implemented')), /غير متاحة/);
});

test('openBluetoothSettings and listPairedBluetoothPrinters operate safely without native runtime', async () => {
  const diag = getBluetoothDiagnostics();
  assert.equal(diag.isNative, false);
  const settingsResult = await openBluetoothSettings();
  assert.equal(settingsResult.mode, 'fallback');
  assert.ok(settingsResult.message.length > 10);

  const devices = await listPairedBluetoothPrinters();
  assert.ok(Array.isArray(devices));
});

test('saved printer records persist cleanly when localStorage is available', () => {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  };

  const afterSave = saveBluetoothPrinterRecord({
    name: 'POS-80',
    address: '00:1a:7d:da:71:13',
  });
  assert.equal(afterSave.length, 1);
  assert.equal(afterSave[0].address, '00:1A:7D:DA:71:13');

  const afterRemove = removeSavedBluetoothPrinterRecord('00:1A:7D:DA:71:13');
  assert.equal(afterRemove.length, 0);
});
