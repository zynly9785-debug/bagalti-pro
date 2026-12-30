package com.baqalatypro.pos;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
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
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(permissions = {
    @Permission(alias = "bluetoothConnect", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
    @Permission(alias = "bluetoothScan", strings = { Manifest.permission.BLUETOOTH_SCAN })
})
public class BluetoothPrinterPlugin extends Plugin {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final byte[] ESC_POS_INIT = new byte[]{0x1B, 0x40};
    private static final byte[] ESC_POS_FEED = new byte[]{0x0A, 0x0A, 0x0A, 0x0A};

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    @Nullable private BluetoothSocket socket;
    @Nullable private BluetoothDevice connectedDevice;
    @Nullable private String lastConnectedAddress;
    @Nullable private String lastConnectedName;
    @Nullable private BroadcastReceiver discoveryReceiver;
    @Nullable private Runnable discoveryTimeoutRunnable;

    @PluginMethod
    public void getConnectionStatus(PluginCall call) {
        BluetoothAdapter adapter = resolveBluetoothAdapter();
        boolean supported = adapter != null;
        boolean enabled = false;
        try {
            enabled = adapter != null && adapter.isEnabled();
        } catch (SecurityException ignored) {}
        boolean connected = socket != null && socket.isConnected();
        JSObject result = new JSObject();
        result.put("supported", supported);
        result.put("bluetoothEnabled", enabled);
        result.put("permissionGranted", hasRequiredConnectPermission());
        result.put("connected", connected);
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
                Activity activity = getActivity();
                if (activity != null) {
                    activity.startActivity(intent);
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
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
            Intent intent = new Intent(action);
            Activity activity = getActivity();
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            return true;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            return false;
        }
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
                        item.put("transport", "classic");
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
            if (!hasRequiredConnectPermission()) {
                requestPermissionForAlias("bluetoothConnect", call, "discoverAfterPermission");
                return;
            }
            if (!hasRequiredScanPermission()) {
                requestPermissionForAlias("bluetoothScan", call, "discoverAfterPermission");
                return;
            }
        }
        startDiscoveryInternal(call);
    }

    @PermissionCallback
    private void discoverAfterPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (!hasRequiredConnectPermission()) {
                call.reject("Bluetooth connect permission was denied");
                return;
            }
            if (!hasRequiredScanPermission()) {
                // Fall back to paired devices gracefully if only scan denied
                listPaired(call);
                return;
            }
        }
        startDiscoveryInternal(call);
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
                    item.put("transport", "classic");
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
                    item.put("name", name.isEmpty() ? ("جهاز Bluetooth (" + address + ")") : name);
                    item.put("address", address);
                    item.put("transport", "classic");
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

        try {
            if (adapter.isDiscovering()) adapter.cancelDiscovery();
            boolean started = adapter.startDiscovery();
            if (!started) {
                finish.run();
                return;
            }
            discoveryTimeoutRunnable = finish;
            mainHandler.postDelayed(discoveryTimeoutRunnable, 7000);
        } catch (SecurityException se) {
            finish.run();
        }
    }

    private void stopDiscoveryReceiver() {
        if (discoveryTimeoutRunnable != null) {
            mainHandler.removeCallbacks(discoveryTimeoutRunnable);
            discoveryTimeoutRunnable = null;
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
        // Stage 1: Standard secure SPP RFCOMM
        try {
            BluetoothSocket s = device.createRfcommSocketToServiceRecord(SPP_UUID);
            s.connect();
            return s;
        } catch (Exception e) {
            lastError = e;
        }
        // Stage 2: Insecure SPP RFCOMM (widely used by 58mm/80mm thermal printers)
        try {
            BluetoothSocket s = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
            s.connect();
            return s;
        } catch (Exception e) {
            lastError = e;
        }
        // Stage 3: Reflection fallback to RFCOMM channel 1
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

    private BluetoothSocket ensureSocketConnected(String fallbackAddress) throws Exception {
        if (socket != null && socket.isConnected()) {
            return socket;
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
        closeSocket();
        BluetoothDevice device = adapter.getRemoteDevice(target);
        BluetoothSocket newSocket = openSocketWithFallback(device);
        socket = newSocket;
        connectedDevice = device;
        lastConnectedAddress = device.getAddress();
        String name = safeName(device);
        lastConnectedName = name.isEmpty() ? target : name;
        return newSocket;
    }

    private void connectToAddress(PluginCall call, String address) {
        executor.execute(() -> {
            try {
                BluetoothSocket newSocket = ensureSocketConnected(address);
                JSObject result = new JSObject();
                result.put("name", lastConnectedName != null ? lastConnectedName : address.trim());
                result.put("address", lastConnectedAddress != null ? lastConnectedAddress : address.trim());
                result.put("connected", newSocket.isConnected());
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
        if (text == null || text.isEmpty()) {
            call.reject("Receipt text is required");
            return;
        }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "printAfterPermission");
        } else {
            printText(call, text, address);
        }
    }

    @PermissionCallback
    private void printAfterPermission(PluginCall call) {
        if (!hasRequiredConnectPermission()) {
            call.reject("Bluetooth connect permission was denied");
            return;
        }
        String text = call.getString("text");
        String address = call.getString("address");
        if (text == null || text.isEmpty()) call.reject("Receipt text is required");
        else printText(call, text, address);
    }

    @PluginMethod
    public void testPrint(PluginCall call) {
        String address = call.getString("address");
        String testReceipt =
            "================================\n"
            + "      Baqalaty Pro POS\n"
            + "      Test Print OK!\n"
            + "   Printer Connected Ready\n"
            + "================================\n";
        if (needsConnectPermission()) {
            call.getData().put("text", testReceipt);
            requestPermissionForAlias("bluetoothConnect", call, "printAfterPermission");
        } else {
            printText(call, testReceipt, address);
        }
    }

    private void printText(PluginCall call, String text, @Nullable String address) {
        executor.execute(() -> {
            try {
                BluetoothSocket current = ensureSocketConnected(address);
                OutputStream output = current.getOutputStream();
                output.write(ESC_POS_INIT);
                output.write(text.getBytes(StandardCharsets.UTF_8));
                output.write(ESC_POS_FEED);
                output.flush();
                JSObject result = new JSObject();
                result.put("printed", true);
                result.put("address", lastConnectedAddress != null ? lastConnectedAddress : "");
                result.put("name", lastConnectedName != null ? lastConnectedName : "");
                call.resolve(result);
            } catch (Exception e) {
                try { closeSocket(); } catch (Exception ignored) {}
                call.reject("Unable to print receipt: " + messageOf(e), e);
            }
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        executor.execute(() -> {
            try {
                lastConnectedAddress = null;
                lastConnectedName = null;
                closeSocket();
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

    private void closeSocket() throws Exception {
        BluetoothSocket old = socket;
        socket = null;
        connectedDevice = null;
        if (old != null) {
            try { old.getOutputStream().close(); } catch (Exception ignored) {}
            old.close();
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
        executor.execute(() -> { try { closeSocket(); } catch (Exception ignored) {} });
        executor.shutdown();
        super.handleOnDestroy();
    }
}
