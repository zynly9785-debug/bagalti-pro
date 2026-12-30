import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectBluetoothPrinterAction,
  openBluetoothSettingsAction,
  searchPairedPrintersAction,
  translateBluetoothError,
} from './bluetoothPrinter.ts';

test('translateBluetoothError maps native and Web Bluetooth errors into clear Arabic', () => {
  assert.match(translateBluetoothError(new Error('Bluetooth connect permission was denied')), /إذن البلوتوث/);
  assert.match(translateBluetoothError(new Error('Bluetooth is disabled')), /البلوتوث مغلق/);
  assert.match(translateBluetoothError(new Error('Unable to open Bluetooth settings')), /إعدادات البلوتوث/);
  assert.match(translateBluetoothError(new Error('NotFoundError: User cancelled the requestDevice() chooser.')), /إلغاء/);
  assert.match(translateBluetoothError(new Error('SecurityError: Access to the feature "bluetooth" is disallowed')), /HTTPS|Android/);
  assert.match(translateBluetoothError(new Error('Unable to connect to Bluetooth printer: timeout')), /تعذر الاتصال بالطابعة/);
});

test('openBluetoothSettingsAction opens native settings cleanly and handles Android browser intent', async () => {
  let openedNative = false;
  const nativeRes = await openBluetoothSettingsAction({
    isNative: true,
    plugin: {
      openBluetoothSettings: async () => {
        openedNative = true;
      },
      listPairedDevices: async () => ({ devices: [] }),
      connect: async () => ({ name: '', address: '' }),
    },
  });
  assert.equal(openedNative, true);
  assert.equal(nativeRes.opened, true);
  assert.equal(nativeRes.tone, 'success');

  let launchedUrl = '';
  const androidWebRes = await openBluetoothSettingsAction({
    isNative: false,
    userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-A525F) Chrome/120.0.0.0 Mobile Safari/537.36',
    isEmbeddedFrame: false,
    openIntentUrl: (url) => {
      launchedUrl = url;
    },
  });
  assert.equal(androidWebRes.opened, true);
  assert.match(launchedUrl, /ACTION_BLUETOOTH_SETTINGS|BLUETOOTH_SETTINGS/);

  const fallbackRes = await openBluetoothSettingsAction({
    isNative: false,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0)',
    isEmbeddedFrame: true,
    webBluetooth: null,
  });
  assert.equal(fallbackRes.opened, false);
  assert.equal(fallbackRes.tone, 'info');
  assert.match(fallbackRes.message, /Android APK/);
});

test('searchPairedPrintersAction returns paired devices on native Android and handles permission denial', async () => {
  const found = await searchPairedPrintersAction({
    isNative: true,
    plugin: {
      openBluetoothSettings: async () => undefined,
      listPairedDevices: async () => ({
        devices: [{ name: 'Xprinter XP-58', address: '00:11:22:33:44:55' }],
      }),
      connect: async () => ({ name: 'Xprinter XP-58', address: '00:11:22:33:44:55' }),
    },
  });
  assert.equal(found.tone, 'success');
  assert.equal(found.devices.length, 1);
  assert.equal(found.devices[0].address, '00:11:22:33:44:55');

  const empty = await searchPairedPrintersAction({
    isNative: true,
    plugin: {
      openBluetoothSettings: async () => undefined,
      listPairedDevices: async () => ({ devices: [] }),
      connect: async () => ({ name: '', address: '' }),
    },
  });
  assert.equal(empty.tone, 'info');
  assert.equal(empty.devices.length, 0);
  assert.match(empty.message, /فتح إعدادات اقتران Bluetooth/);

  const denied = await searchPairedPrintersAction({
    isNative: true,
    plugin: {
      openBluetoothSettings: async () => undefined,
      listPairedDevices: async () => {
        throw new Error('Bluetooth connect permission was denied');
      },
      connect: async () => ({ name: '', address: '' }),
    },
  });
  assert.equal(denied.tone, 'error');
  assert.equal(denied.permissionDenied, true);
  assert.match(denied.message, /إذن البلوتوث/);
});

test('searchPairedPrintersAction and connectBluetoothPrinterAction support Web Bluetooth BLE devices', async () => {
  let gattConnected = false;
  const webBluetooth = {
    getDevices: async () => [
      {
        id: 'ble-printer-1',
        name: 'POS-58-BLE',
        gatt: {
          connected: false,
          connect: async () => {
            gattConnected = true;
          },
        },
      },
    ],
    requestDevice: async () => ({
      id: 'ble-printer-2',
      name: 'RPP02N',
    }),
  };

  const searchRes = await searchPairedPrintersAction({
    isNative: false,
    isEmbeddedFrame: false,
    webBluetooth,
  });
  assert.equal(searchRes.tone, 'success');
  assert.equal(searchRes.devices.length, 2);
  assert.equal(searchRes.devices[0].transport, 'ble');

  const connectRes = await connectBluetoothPrinterAction(searchRes.devices[0], {
    isNative: false,
    webBluetooth,
  });
  assert.equal(connectRes.connected, true);
  assert.equal(gattConnected, true);
  assert.match(connectRes.message, /POS-58-BLE/);
});
