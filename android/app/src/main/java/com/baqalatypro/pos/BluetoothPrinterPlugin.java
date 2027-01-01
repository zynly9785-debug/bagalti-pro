package com.baqalatypro.pos;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothSocket;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.Settings;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextDirectionHeuristics;
import android.text.TextPaint;
import android.text.TextUtils;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.result.ActivityResult;
import androidx.annotation.Nullable;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(permissions = {
    @Permission(alias = "bluetoothConnect", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
    @Permission(alias = "bluetoothScan", strings = { Manifest.permission.BLUETOOTH_SCAN }),
    @Permission(alias = "bluetoothLocation", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION })
})
public class BluetoothPrinterPlugin extends Plugin {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final byte[] ESC_POS_INIT = new byte[]{0x1B, 0x40};
    private static final byte[] ESC_POS_FEED = new byte[]{0x0D, 0x0A, 0x0D, 0x0A, 0x0D, 0x0A};
    private static final String DEFAULT_TEST_RECEIPT =
        "================================\n"
        + "      Baqalaty Pro POS\n"
        + "      Test Print OK!\n"
        + "   Printer Connected Ready\n"
        + "================================\n";

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, String> pendingPrintTexts = new ConcurrentHashMap<>();
    private final Map<String, String> pendingPrintAddresses = new ConcurrentHashMap<>();
    private final Map<String, Integer> pendingPrintWidths = new ConcurrentHashMap<>();
    @Nullable private WebView activePrintWebView;

    @Nullable private BluetoothSocket socket;
    @Nullable private BluetoothDevice connectedDevice;
    @Nullable private BluetoothGatt activeGatt;
    @Nullable private BluetoothGattCharacteristic activeGattWriteChar;
    private volatile boolean gattReady = false;
    @Nullable private volatile CountDownLatch gattConnectLatch;
    @Nullable private volatile CountDownLatch gattWriteLatch;
    private volatile boolean gattLastWriteOk = false;

    @Nullable private String lastConnectedAddress;
    @Nullable private String lastConnectedName;
    @Nullable private String lastConnectedTransport;

    @Nullable private BroadcastReceiver discoveryReceiver;
    @Nullable private ScanCallback bleScanCallback;
    @Nullable private BluetoothLeScanner activeBleScanner;
    @Nullable private Runnable discoveryTimeoutRunnable;

    @PluginMethod
    public void getConnectionStatus(PluginCall call) {
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        boolean supported = adapter != null;
        boolean enabled = false;
        try {
            enabled = adapter != null && adapter.isEnabled();
        } catch (SecurityException ignored) {}
        boolean rfcommConnected = socket != null && socket.isConnected();
        boolean bleConnected = activeGatt != null && gattReady && activeGattWriteChar != null;
        boolean connected = rfcommConnected || bleConnected;
        JSObject result = new JSObject();
        result.put("supported", supported);
        result.put("bluetoothEnabled", enabled);
        result.put("permissionGranted", hasRequiredConnectPermission());
        result.put("connected", connected);
        result.put("transport", connected ? (lastConnectedTransport != null ? lastConnectedTransport : (bleConnected ? "ble" : "classic")) : "");
        result.put("name", connected ? (lastConnectedName != null ? lastConnectedName : "") : "");
        result.put("address", connected ? (lastConnectedAddress != null ? lastConnectedAddress : "") : "");
        call.resolve(result);
    }

    @PluginMethod
    public void openBluetoothSettings(PluginCall call) {
        Runnable launch = () -> {
            try {
                if (!launchSettingsIntent(Settings.ACTION_BLUETOOTH_SETTINGS)
                    && !launchSettingsIntent(Settings.ACTION_WIRELESS_SETTINGS)
                    && !launchSettingsIntent(Settings.ACTION_SETTINGS)) {
                    call.reject("Unable to open Bluetooth settings");
                    return;
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("Unable to open Bluetooth settings: " + messageOf(e), e);
            }
        };
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(launch);
        } else {
            launch.run();
        }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Runnable launch = () -> {
            try {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(android.net.Uri.fromParts("package", getContext().getPackageName(), null));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                Activity activity = getActivity();
                if (activity != null) {
                    activity.startActivity(intent);
                } else {
                    getContext().startActivity(intent);
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("Unable to open app settings: " + messageOf(e), e);
            }
        };
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(launch);
        } else {
            launch.run();
        }
    }

    private boolean launchSettingsIntent(String action) {
        try {
            Context ctx = getContext();
            if (ctx == null) return false;
            Intent intent = new Intent(action);
            Activity activity = getActivity();
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            }
            return true;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            return false;
        }
    }

    @PluginMethod
    public void systemPrint(PluginCall call) {
        final String jobName = nonEmpty(call.getString("jobName"), "Baqalaty Pro Receipt");
        final int widthMm = parseWidthMm(call.getInt("widthMm", 58));
        final String providedHtml = call.getString("html");
        final String providedText = call.getString("text");
        final String htmlContent = (providedHtml != null && !providedHtml.trim().isEmpty())
            ? providedHtml
            : buildPrintableReceiptHtml(nonEmpty(providedText, DEFAULT_TEST_RECEIPT), widthMm);

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active Android screen available for printing");
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                final WebView printWebView = new WebView(activity);
                printWebView.getSettings().setJavaScriptEnabled(false);
                printWebView.getSettings().setAllowFileAccess(false);
                printWebView.getSettings().setAllowContentAccess(false);
                activePrintWebView = printWebView;

                final boolean[] handled = new boolean[]{false};
                printWebView.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        return true;
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        if (handled[0]) return;
                        handled[0] = true;
                        try {
                            PrintManager printManager = (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                            if (printManager == null) {
                                activePrintWebView = null;
                                call.reject("Android print service is unavailable on this device");
                                return;
                            }
                            PrintDocumentAdapter adapter = printWebView.createPrintDocumentAdapter(jobName);
                            PrintAttributes.Builder attrBuilder = new PrintAttributes.Builder()
                                .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME)
                                .setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                            if (widthMm >= 72) {
                                attrBuilder.setMediaSize(new PrintAttributes.MediaSize("ROLL_80", "80mm", 3150, 8270));
                            } else {
                                attrBuilder.setMediaSize(new PrintAttributes.MediaSize("ROLL_58", "58mm", 2280, 7870));
                            }
                            printManager.print(jobName, adapter, attrBuilder.build());
                            JSObject res = new JSObject();
                            res.put("started", true);
                            call.resolve(res);
                        } catch (Exception e) {
                            activePrintWebView = null;
                            call.reject("Unable to launch Android print dialog: " + messageOf(e), e);
                        }
                    }
                });
                printWebView.loadDataWithBaseURL(null, htmlContent, "text/html", "UTF-8", null);
            } catch (Exception e) {
                activePrintWebView = null;
                call.reject("Unable to prepare receipt for printing: " + messageOf(e), e);
            }
        });
    }

    @PluginMethod
    public void listPairedDevices(PluginCall call) {
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "listAfterPermission");
        } else {
            ensureEnabledAndList(call);
        }
    }

    @PermissionCallback
    private void listAfterPermission(PluginCall call) {
        if (hasRequiredConnectPermission()) {
            ensureEnabledAndList(call);
        } else {
            call.reject("Bluetooth connect permission was denied");
        }
    }

    private void ensureEnabledAndList(PluginCall call) {
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device");
            return;
        }
        if (!adapter.isEnabled()) {
            Activity activity = getActivity();
            if (activity != null) {
                activity.runOnUiThread(() -> {
                    try {
                        Intent enableIntent = new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE);
                        startActivityForResult(call, enableIntent, "enableBluetoothResult");
                    } catch (Exception e) {
                        call.reject("Bluetooth is disabled");
                    }
                });
            } else {
                call.reject("Bluetooth is disabled");
            }
            return;
        }
        listPaired(call);
    }

    @ActivityCallback
    private void enableBluetoothResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        if (adapter != null && adapter.isEnabled()) {
            listPaired(call);
        } else {
            call.reject("Bluetooth is disabled");
        }
    }

    private void listPaired(PluginCall call) {
        executor.execute(() -> {
            try {
                BluetoothAdapter adapter = resolveBluetoothAdapter();
                if (adapter == null) throw new IllegalStateException("Bluetooth is not supported on this device");
                if (!adapter.isEnabled()) throw new IllegalStateException("Bluetooth is disabled");
                JSArray devices = new JSArray();
                Set<BluetoothDevice> paired = adapter.getBondedDevices();
                if (paired != null) {
                    for (BluetoothDevice device : paired) {
                        String address = device.getAddress();
                        if (address == null || address.trim().isEmpty()) continue;
                        String name = safeName(device);
                        JSObject item = new JSObject();
                        item.put("name", name.isEmpty() ? ("طابعة Bluetooth (" + address + ")") : name);
                        item.put("address", address);
                        item.put("transport", device.getType() == BluetoothDevice.DEVICE_TYPE_LE ? "ble" : "classic");
                        item.put("paired", true);
                        devices.put(item);
                    }
                }
                JSObject result = new JSObject();
                result.put("devices", devices);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Unable to list paired Bluetooth devices: " + messageOf(e), e);
            }
        });
    }

    @PluginMethod
    public void discoverPrinters(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            List<String> aliases = new ArrayList<>();
            if (!hasRequiredConnectPermission()) aliases.add("bluetoothConnect");
            if (!hasRequiredScanPermission()) aliases.add("bluetoothScan");
            if (!aliases.isEmpty()) {
                requestPermissionForAliases(aliases.toArray(new String[0]), call, "discoverAfterPermission");
                return;
            }
        } else if (!hasLegacyLocationPermission()) {
            requestPermissionForAlias("bluetoothLocation", call, "discoverAfterPermission");
            return;
        }
        ensureEnabledAndDiscover(call);
    }

    @PermissionCallback
    private void discoverAfterPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (!hasRequiredConnectPermission()) {
                call.reject("Bluetooth connect permission was denied");
                return;
            }
            if (!hasRequiredScanPermission()) {
                ensureEnabledAndList(call);
                return;
            }
        } else if (!hasLegacyLocationPermission()) {
            ensureEnabledAndList(call);
            return;
        }
        ensureEnabledAndDiscover(call);
    }

    private void ensureEnabledAndDiscover(PluginCall call) {
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device");
            return;
        }
        if (!adapter.isEnabled()) {
            Activity activity = getActivity();
            if (activity != null) {
                activity.runOnUiThread(() -> {
                    try {
                        Intent enableIntent = new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE);
                        startActivityForResult(call, enableIntent, "enableBluetoothForDiscoverResult");
                    } catch (Exception e) {
                        call.reject("Bluetooth is disabled");
                    }
                });
            } else {
                call.reject("Bluetooth is disabled");
            }
            return;
        }
        startDiscoveryInternal(call);
    }

    @ActivityCallback
    private void enableBluetoothForDiscoverResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        if (adapter != null && adapter.isEnabled()) {
            startDiscoveryInternal(call);
        } else {
            call.reject("Bluetooth is disabled");
        }
    }

    private void startDiscoveryInternal(PluginCall call) {
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth is disabled");
            return;
        }
        stopDiscoveryReceiver();
        Map<String, JSObject> found = new LinkedHashMap<>();
        try {
            Set<BluetoothDevice> paired = adapter.getBondedDevices();
            if (paired != null) {
                for (BluetoothDevice device : paired) {
                    String address = device.getAddress();
                    if (address == null || address.trim().isEmpty()) continue;
                    String name = safeName(device);
                    JSObject item = new JSObject();
                    item.put("name", name.isEmpty() ? ("طابعة Bluetooth (" + address + ")") : name);
                    item.put("address", address);
                    item.put("transport", device.getType() == BluetoothDevice.DEVICE_TYPE_LE ? "ble" : "classic");
                    item.put("paired", true);
                    found.put(address, item);
                }
            }
        } catch (SecurityException ignored) {}

        final boolean[] resolved = new boolean[]{false};
        final Runnable finish = () -> {
            if (resolved[0]) return;
            resolved[0] = true;
            try {
                if (adapter.isDiscovering()) adapter.cancelDiscovery();
            } catch (SecurityException ignored) {}
            stopDiscoveryReceiver();
            JSArray devices = new JSArray();
            for (JSObject obj : found.values()) devices.put(obj);
            call.resolve(new JSObject().put("devices", devices));
        };

        discoveryReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String action = intent.getAction();
                if (BluetoothDevice.ACTION_FOUND.equals(action)) {
                    BluetoothDevice device = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                        ? intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice.class)
                        : intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                    if (device == null) return;
                    String address = device.getAddress();
                    if (address == null || address.trim().isEmpty() || found.containsKey(address)) return;
                    String name = safeName(device);
                    JSObject item = new JSObject();
                    item.put("name", name.isEmpty() ? ("طابعة Bluetooth (" + address + ")") : name);
                    item.put("address", address);
                    item.put("transport", device.getType() == BluetoothDevice.DEVICE_TYPE_LE ? "ble" : "classic");
                    item.put("paired", false);
                    found.put(address, item);
                } else if (BluetoothAdapter.ACTION_DISCOVERY_FINISHED.equals(action)) {
                    finish.run();
                }
            }
        };

        IntentFilter filter = new IntentFilter();
        filter.addAction(BluetoothDevice.ACTION_FOUND);
        filter.addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED);
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ctx.registerReceiver(discoveryReceiver, filter, Context.RECEIVER_EXPORTED);
        } else {
            ctx.registerReceiver(discoveryReceiver, filter);
        }

        // Also run BLE scan in parallel for dual-mode / BLE thermal printers
        try {
            BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
            if (scanner != null && (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || hasRequiredScanPermission())) {
                activeBleScanner = scanner;
                bleScanCallback = new ScanCallback() {
                    @Override
                    public void onScanResult(int callbackType, ScanResult result) {
                        if (result == null || result.getDevice() == null) return;
                        BluetoothDevice device = result.getDevice();
                        String address = device.getAddress();
                        if (address == null || address.trim().isEmpty() || found.containsKey(address)) return;
                        String name = safeName(device);
                        if (name.isEmpty() && result.getScanRecord() != null && result.getScanRecord().getDeviceName() != null) {
                            name = result.getScanRecord().getDeviceName().trim();
                        }
                        if (name.isEmpty()) return;
                        JSObject item = new JSObject();
                        item.put("name", name);
                        item.put("address", address);
                        item.put("transport", "ble");
                        item.put("paired", false);
                        found.put(address, item);
                    }
                };
                scanner.startScan(bleScanCallback);
            }
        } catch (Exception ignored) {}

        try {
            if (adapter.isDiscovering()) adapter.cancelDiscovery();
            boolean started = adapter.startDiscovery();
            if (!started && bleScanCallback == null) {
                finish.run();
                return;
            }
            discoveryTimeoutRunnable = finish;
            mainHandler.postDelayed(discoveryTimeoutRunnable, 6500);
        } catch (SecurityException se) {
            if (bleScanCallback == null) {
                finish.run();
            } else {
                discoveryTimeoutRunnable = finish;
                mainHandler.postDelayed(discoveryTimeoutRunnable, 6500);
            }
        }
    }

    private void stopDiscoveryReceiver() {
        if (discoveryTimeoutRunnable != null) {
            mainHandler.removeCallbacks(discoveryTimeoutRunnable);
            discoveryTimeoutRunnable = null;
        }
        if (bleScanCallback != null && activeBleScanner != null) {
            try {
                activeBleScanner.stopScan(bleScanCallback);
            } catch (Exception ignored) {}
            bleScanCallback = null;
            activeBleScanner = null;
        }
        if (discoveryReceiver != null) {
            try {
                getContext().unregisterReceiver(discoveryReceiver);
            } catch (Exception ignored) {}
            discoveryReceiver = null;
        }
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String address = call.getString("address");
        if (address == null || address.trim().isEmpty()) {
            call.reject("A Bluetooth MAC address is required");
            return;
        }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "connectAfterPermission");
        } else {
            connectToAddress(call, address);
        }
    }

    @PermissionCallback
    private void connectAfterPermission(PluginCall call) {
        if (!hasRequiredConnectPermission()) {
            call.reject("Bluetooth connect permission was denied");
            return;
        }
        String address = call.getString("address");
        if (address == null || address.trim().isEmpty()) call.reject("A Bluetooth MAC address is required");
        else connectToAddress(call, address);
    }

    private BluetoothSocket openSocketWithFallback(BluetoothDevice device) throws Exception {
        Exception lastError = null;
        try {
            BluetoothSocket s = device.createRfcommSocketToServiceRecord(SPP_UUID);
            s.connect();
            return s;
        } catch (Exception e) {
            lastError = e;
        }
        try {
            BluetoothSocket s = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
            s.connect();
            return s;
        } catch (Exception e) {
            lastError = e;
        }
        try {
            Method m = device.getClass().getMethod("createRfcommSocket", int.class);
            BluetoothSocket s = (BluetoothSocket) m.invoke(device, 1);
            if (s != null) {
                s.connect();
                return s;
            }
        } catch (Exception e) {
            lastError = e;
        }
        throw lastError != null ? lastError : new IllegalStateException("Unable to open Bluetooth RFCOMM socket");
    }

    private boolean connectBleGatt(BluetoothDevice device) {
        closeGatt();
        CountDownLatch latch = new CountDownLatch(1);
        gattConnectLatch = latch;
        gattReady = false;
        BluetoothGattCallback cb = new BluetoothGattCallback() {
            @Override
            public void onConnectionStateChange(BluetoothGatt gatt, int status, int newState) {
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    try {
                        gatt.discoverServices();
                    } catch (SecurityException se) {
                        gattReady = false;
                        latch.countDown();
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                    gattReady = false;
                    latch.countDown();
                }
            }

            @Override
            public void onServicesDiscovered(BluetoothGatt gatt, int status) {
                if (status == BluetoothGatt.GATT_SUCCESS) {
                    BluetoothGattCharacteristic foundChar = findWritableCharacteristic(gatt);
                    if (foundChar != null) {
                        activeGattWriteChar = foundChar;
                        gattReady = true;
                    }
                }
                latch.countDown();
            }

            @Override
            public void onCharacteristicWrite(BluetoothGatt gatt, BluetoothGattCharacteristic characteristic, int status) {
                gattLastWriteOk = (status == BluetoothGatt.GATT_SUCCESS);
                CountDownLatch wl = gattWriteLatch;
                if (wl != null) wl.countDown();
            }
        };
        try {
            activeGatt = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? device.connectGatt(getContext(), false, cb, BluetoothDevice.TRANSPORT_LE)
                : device.connectGatt(getContext(), false, cb);
            latch.await(8, TimeUnit.SECONDS);
            return gattReady && activeGattWriteChar != null;
        } catch (Exception e) {
            closeGatt();
            return false;
        } finally {
            gattConnectLatch = null;
        }
    }

    @Nullable
    private BluetoothGattCharacteristic findWritableCharacteristic(BluetoothGatt gatt) {
        List<BluetoothGattService> services = gatt.getServices();
        if (services == null) return null;
        BluetoothGattCharacteristic fallback = null;
        for (BluetoothGattService svc : services) {
            if (svc.getCharacteristics() == null) continue;
            for (BluetoothGattCharacteristic ch : svc.getCharacteristics()) {
                int props = ch.getProperties();
                boolean canWriteNoResp = (props & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0;
                boolean canWrite = (props & BluetoothGattCharacteristic.PROPERTY_WRITE) != 0;
                if (canWriteNoResp) return ch;
                if (canWrite && fallback == null) fallback = ch;
            }
        }
        return fallback;
    }

    private void ensurePrinterConnected(String fallbackAddress) throws Exception {
        if (socket != null && socket.isConnected()) {
            return;
        }
        if (activeGatt != null && gattReady && activeGattWriteChar != null) {
            return;
        }
        String target = (fallbackAddress != null && !fallbackAddress.trim().isEmpty())
            ? fallbackAddress.trim()
            : lastConnectedAddress;
        if (target == null || target.trim().isEmpty()) {
            throw new IllegalStateException("No connected printer");
        }
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        if (adapter == null) throw new IllegalStateException("Bluetooth is not supported on this device");
        if (!adapter.isEnabled()) throw new IllegalStateException("Bluetooth is disabled");
        try {
            if (adapter.isDiscovering()) adapter.cancelDiscovery();
        } catch (SecurityException ignored) {}

        closeConnections();
        BluetoothDevice device = adapter.getRemoteDevice(target);
        String name = safeName(device);
        String resolvedName = name.isEmpty() ? target : name;

        if (device.getType() == BluetoothDevice.DEVICE_TYPE_LE) {
            if (connectBleGatt(device)) {
                connectedDevice = device;
                lastConnectedAddress = device.getAddress();
                lastConnectedName = resolvedName;
                lastConnectedTransport = "ble";
                return;
            }
        }

        try {
            BluetoothSocket newSocket = openSocketWithFallback(device);
            socket = newSocket;
            connectedDevice = device;
            lastConnectedAddress = device.getAddress();
            lastConnectedName = resolvedName;
            lastConnectedTransport = "classic";
        } catch (Exception classicErr) {
            if (connectBleGatt(device)) {
                connectedDevice = device;
                lastConnectedAddress = device.getAddress();
                lastConnectedName = resolvedName;
                lastConnectedTransport = "ble";
                return;
            }
            throw classicErr;
        }
    }

    private void connectToAddress(PluginCall call, String address) {
        executor.execute(() -> {
            try {
                // Force fresh connection check on explicit user connect
                closeConnections();
                ensurePrinterConnected(address);
                JSObject result = new JSObject();
                result.put("name", lastConnectedName != null ? lastConnectedName : address.trim());
                result.put("address", lastConnectedAddress != null ? lastConnectedAddress : address.trim());
                result.put("transport", lastConnectedTransport != null ? lastConnectedTransport : "classic");
                result.put("connected", true);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Unable to connect to Bluetooth printer: " + messageOf(e), e);
            }
        });
    }

    @PluginMethod
    public void print(PluginCall call) {
        String text = call.getString("text");
        String address = call.getString("address");
        int widthMm = parseWidthMm(call.getInt("widthMm", 58));
        if (text == null || text.isEmpty()) {
            call.reject("Receipt text is required");
            return;
        }
        if (needsConnectPermission()) {
            String cid = call.getCallbackId();
            pendingPrintTexts.put(cid, text);
            if (address != null && !address.trim().isEmpty()) {
                pendingPrintAddresses.put(cid, address.trim());
            }
            pendingPrintWidths.put(cid, widthMm);
            requestPermissionForAlias("bluetoothConnect", call, "printAfterPermission");
        } else {
            printText(call, text, address, widthMm);
        }
    }

    @PermissionCallback
    private void printAfterPermission(PluginCall call) {
        String cid = call.getCallbackId();
        String savedText = pendingPrintTexts.remove(cid);
        String savedAddress = pendingPrintAddresses.remove(cid);
        Integer savedWidth = pendingPrintWidths.remove(cid);
        if (!hasRequiredConnectPermission()) {
            call.reject("Bluetooth connect permission was denied");
            return;
        }
        String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            text = savedText != null ? savedText : DEFAULT_TEST_RECEIPT;
        }
        String address = call.getString("address");
        if (address == null || address.trim().isEmpty()) {
            address = savedAddress;
        }
        int widthMm = parseWidthMm(savedWidth != null ? savedWidth : call.getInt("widthMm", 58));
        printText(call, text, address, widthMm);
    }

    @PluginMethod
    public void testPrint(PluginCall call) {
        String address = call.getString("address");
        String customText = call.getString("text");
        String text = (customText != null && !customText.trim().isEmpty()) ? customText : DEFAULT_TEST_RECEIPT;
        int widthMm = parseWidthMm(call.getInt("widthMm", 58));
        if (needsConnectPermission()) {
            String cid = call.getCallbackId();
            pendingPrintTexts.put(cid, text);
            if (address != null && !address.trim().isEmpty()) {
                pendingPrintAddresses.put(cid, address.trim());
            }
            pendingPrintWidths.put(cid, widthMm);
            requestPermissionForAlias("bluetoothConnect", call, "printAfterPermission");
        } else {
            printText(call, text, address, widthMm);
        }
    }

    private void writePayloadOverCurrentTransport(byte[] payload) throws Exception {
        if (socket != null && socket.isConnected()) {
            OutputStream output = socket.getOutputStream();
            output.write(ESC_POS_INIT);
            int chunkSize = 512;
            for (int offset = 0; offset < payload.length; offset += chunkSize) {
                int len = Math.min(chunkSize, payload.length - offset);
                output.write(payload, offset, len);
                output.flush();
                if (payload.length > chunkSize) {
                    try { Thread.sleep(12); } catch (InterruptedException ignored) {}
                }
            }
            output.write(ESC_POS_FEED);
            output.flush();
            try { Thread.sleep(220); } catch (InterruptedException ignored) {}
            return;
        }
        if (activeGatt != null && gattReady && activeGattWriteChar != null) {
            byte[] full = new byte[ESC_POS_INIT.length + payload.length + ESC_POS_FEED.length];
            System.arraycopy(ESC_POS_INIT, 0, full, 0, ESC_POS_INIT.length);
            System.arraycopy(payload, 0, full, ESC_POS_INIT.length, payload.length);
            System.arraycopy(ESC_POS_FEED, 0, full, ESC_POS_INIT.length + payload.length, ESC_POS_FEED.length);

            int writeType = (activeGattWriteChar.getProperties() & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
                ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
            int chunkSize = 20;
            for (int offset = 0; offset < full.length; offset += chunkSize) {
                int len = Math.min(chunkSize, full.length - offset);
                byte[] chunk = new byte[len];
                System.arraycopy(full, offset, chunk, 0, len);
                CountDownLatch wl = new CountDownLatch(1);
                gattWriteLatch = wl;
                gattLastWriteOk = false;
                boolean initiated;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    initiated = activeGatt.writeCharacteristic(activeGattWriteChar, chunk, writeType) == BluetoothStatusCodes_SUCCESS();
                } else {
                    activeGattWriteChar.setWriteType(writeType);
                    activeGattWriteChar.setValue(chunk);
                    initiated = activeGatt.writeCharacteristic(activeGattWriteChar);
                }
                if (!initiated) {
                    throw new IOException("BLE GATT write failed to start");
                }
                wl.await(2, TimeUnit.SECONDS);
                if (!gattLastWriteOk && writeType == BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) {
                    throw new IOException("BLE GATT write failed");
                }
                Thread.sleep(15);
            }
            return;
        }
        throw new IllegalStateException("No connected printer");
    }

    private static int BluetoothStatusCodes_SUCCESS() {
        return 0;
    }

    private void printText(PluginCall call, String text, @Nullable String address, int widthMm) {
        executor.execute(() -> {
            String normalized = text.replace("\r\n", "\n").replace("\n", "\r\n");
            byte[] payload;
            try {
                if (containsNonAscii(normalized)) {
                    // Render RTL Arabic text as a crisp 1-bit ESC/POS GS v 0 raster bitmap
                    // so 58mm/80mm thermal printers print connected Arabic letters accurately.
                    payload = renderTextToEscPosRaster(text.replace("\r\n", "\n"), widthMm);
                } else {
                    payload = normalized.getBytes(StandardCharsets.UTF_8);
                }
                ensurePrinterConnected(address);
                try {
                    writePayloadOverCurrentTransport(payload);
                } catch (Exception firstWriteError) {
                    // Reconnect once automatically in case cached BluetoothSocket became stale
                    closeConnections();
                    ensurePrinterConnected(address);
                    writePayloadOverCurrentTransport(payload);
                }
                JSObject result = new JSObject();
                result.put("printed", true);
                result.put("rasterized", containsNonAscii(normalized));
                result.put("address", lastConnectedAddress != null ? lastConnectedAddress : "");
                result.put("name", lastConnectedName != null ? lastConnectedName : "");
                call.resolve(result);
            } catch (Exception e) {
                try { closeConnections(); } catch (Exception ignored) {}
                call.reject("Unable to print receipt: " + messageOf(e), e);
            }
        });
    }

    private static boolean containsNonAscii(String text) {
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) > 127) return true;
        }
        return false;
    }

    private static int parseWidthMm(@Nullable Integer raw) {
        if (raw != null && raw >= 72) return 80;
        return 58;
    }

    private static String nonEmpty(@Nullable String value, String fallback) {
        return (value != null && !value.trim().isEmpty()) ? value : fallback;
    }

    private static String buildPrintableReceiptHtml(String text, int widthMm) {
        String safe = TextUtils.htmlEncode(text.replace("\r\n", "\n")).replace("\n", "<br/>");
        int cssWidth = widthMm >= 72 ? 72 : 52;
        return "<!DOCTYPE html><html lang=\"ar\" dir=\"rtl\"><head><meta charset=\"UTF-8\"/>"
            + "<style>"
            + "@page { margin: 2mm; }"
            + "body { margin: 0; padding: 6px 8px; background: #fff; color: #000; font-family: sans-serif; direction: rtl; }"
            + ".receipt { width: " + cssWidth + "mm; margin: 0 auto; font-size: 12px; line-height: 1.55; font-weight: 600; word-wrap: break-word; }"
            + "</style></head><body><div class=\"receipt\">" + safe + "</div></body></html>";
    }

    private static byte[] renderTextToEscPosRaster(String text, int widthMm) {
        int canvasWidth = widthMm >= 72 ? 576 : 384;
        int paddingX = 12;
        int paddingY = 10;
        int contentWidth = canvasWidth - (paddingX * 2);
        float textSize = widthMm >= 72 ? 25f : 22f;

        TextPaint paint = new TextPaint(TextPaint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.BLACK);
        paint.setTextSize(textSize);
        paint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));

        StaticLayout layout;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            layout = StaticLayout.Builder.obtain(text, 0, text.length(), paint, contentWidth)
                .setAlignment(Layout.Alignment.ALIGN_CENTER)
                .setTextDirection(TextDirectionHeuristics.RTL)
                .setLineSpacing(4f, 1.05f)
                .setIncludePad(true)
                .build();
        } else {
            layout = new StaticLayout(text, paint, contentWidth, Layout.Alignment.ALIGN_CENTER, 1.05f, 4f, true);
        }

        int totalHeight = Math.max(24, layout.getHeight() + (paddingY * 2));
        Bitmap bitmap = Bitmap.createBitmap(canvasWidth, totalHeight, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        canvas.drawColor(Color.WHITE);
        canvas.save();
        canvas.translate(paddingX, paddingY);
        layout.draw(canvas);
        canvas.restore();

        try {
            int bytesPerRow = (canvasWidth + 7) / 8;
            int[] pixels = new int[canvasWidth * totalHeight];
            bitmap.getPixels(pixels, 0, canvasWidth, 0, 0, canvasWidth, totalHeight);

            ByteArrayOutputStream out = new ByteArrayOutputStream();
            int maxBandRows = 160;
            for (int startY = 0; startY < totalHeight; startY += maxBandRows) {
                int bandHeight = Math.min(maxBandRows, totalHeight - startY);
                // ESC/POS GS v 0 raster bit image header: 1D 76 30 00 xL xH yL yH
                out.write(0x1D);
                out.write(0x76);
                out.write(0x30);
                out.write(0x00);
                out.write(bytesPerRow & 0xFF);
                out.write((bytesPerRow >> 8) & 0xFF);
                out.write(bandHeight & 0xFF);
                out.write((bandHeight >> 8) & 0xFF);

                for (int y = 0; y < bandHeight; y++) {
                    int rowOffset = (startY + y) * canvasWidth;
                    for (int byteX = 0; byteX < bytesPerRow; byteX++) {
                        int b = 0;
                        for (int bit = 0; bit < 8; bit++) {
                            int x = byteX * 8 + bit;
                            if (x < canvasWidth) {
                                int px = pixels[rowOffset + x];
                                int lum = ((px >> 16) & 0xFF) * 30 + ((px >> 8) & 0xFF) * 59 + (px & 0xFF) * 11;
                                if (lum < 16500) {
                                    b |= (0x80 >> bit);
                                }
                            }
                        }
                        out.write(b);
                    }
                }
            }
            return out.toByteArray();
        } finally {
            bitmap.recycle();
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        executor.execute(() -> {
            try {
                lastConnectedAddress = null;
                lastConnectedName = null;
                lastConnectedTransport = null;
                closeConnections();
                call.resolve();
            } catch (Exception e) {
                call.reject("Unable to disconnect printer", e);
            }
        });
    }

    @Nullable
    private BluetoothAdapter resolveBluetoothAdapter() {
        Context ctx = getContext();
        if (ctx != null) {
            BluetoothManager manager = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
            if (manager != null && manager.getAdapter() != null) {
                return manager.getAdapter();
            }
        }
        return BluetoothAdapter.getDefaultAdapter();
    }

    private void closeConnections() {
        closeSocketQuietly();
        closeGatt();
    }

    private void closeSocketQuietly() {
        BluetoothSocket old = socket;
        socket = null;
        connectedDevice = null;
        if (old != null) {
            try { old.getOutputStream().close(); } catch (Exception ignored) {}
            try { old.close(); } catch (Exception ignored) {}
        }
    }

    private void closeGatt() {
        BluetoothGatt gatt = activeGatt;
        activeGatt = null;
        activeGattWriteChar = null;
        gattReady = false;
        if (gatt != null) {
            try { gatt.disconnect(); } catch (Exception ignored) {}
            try { gatt.close(); } catch (Exception ignored) {}
        }
    }

    private boolean needsConnectPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasRequiredConnectPermission() { return !needsConnectPermission(); }

    private boolean hasRequiredScanPermission() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasLegacyLocationPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            || Build.VERSION.SDK_INT < Build.VERSION_CODES.M
            || getContext().checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || getContext().checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private static String safeName(BluetoothDevice device) {
        try {
            String name = device.getName();
            return name == null ? "" : name.trim();
        } catch (SecurityException e) { return ""; }
    }

    private static String messageOf(Exception e) {
        return e.getLocalizedMessage() == null ? e.getClass().getSimpleName() : e.getLocalizedMessage();
    }

    @Override
    protected void handleOnDestroy() {
        stopDiscoveryReceiver();
        activePrintWebView = null;
        executor.execute(this::closeConnections);
        executor.shutdown();
        super.handleOnDestroy();
    }
}
