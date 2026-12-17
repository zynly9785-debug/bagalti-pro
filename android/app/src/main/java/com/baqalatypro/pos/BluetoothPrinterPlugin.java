package com.baqalatypro.pos;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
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
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(permissions = {
    @Permission(alias = "bluetoothConnect", strings = { Manifest.permission.BLUETOOTH_CONNECT })
})
public class BluetoothPrinterPlugin extends Plugin {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    @Nullable private BluetoothSocket socket;
    @Nullable private BluetoothDevice connectedDevice;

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
                intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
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
        if (hasRequiredPermission()) {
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
        if (!hasRequiredPermission()) {
            call.reject("Bluetooth connect permission was denied");
            return;
        }
        String address = call.getString("address");
        if (address == null || address.trim().isEmpty()) call.reject("A Bluetooth MAC address is required");
        else connectToAddress(call, address);
    }

    private void connectToAddress(PluginCall call, String address) {
        executor.execute(() -> {
            BluetoothSocket newSocket = null;
            try {
                BluetoothAdapter adapter = resolveBluetoothAdapter();
                if (adapter == null) throw new IllegalStateException("Bluetooth is not supported on this device");
                if (!adapter.isEnabled()) throw new IllegalStateException("Bluetooth is disabled");
                try {
                    if (adapter.isDiscovering()) adapter.cancelDiscovery();
                } catch (SecurityException ignored) {}
                BluetoothDevice device = adapter.getRemoteDevice(address.trim());
                closeSocket();
                newSocket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                newSocket.connect();
                socket = newSocket;
                connectedDevice = device;
                JSObject result = new JSObject();
                String name = safeName(device);
                result.put("name", name.isEmpty() ? address.trim() : name);
                result.put("address", device.getAddress());
                call.resolve(result);
            } catch (Exception e) {
                if (newSocket != null) try { newSocket.close(); } catch (Exception ignored) {}
                call.reject("Unable to connect to Bluetooth printer: " + messageOf(e), e);
            }
        });
    }

    @PluginMethod
    public void print(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("Receipt text is required");
            return;
        }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "printAfterPermission");
        } else {
            printText(call, text);
        }
    }

    @PermissionCallback
    private void printAfterPermission(PluginCall call) {
        if (!hasRequiredPermission()) {
            call.reject("Bluetooth connect permission was denied");
            return;
        }
        String text = call.getString("text");
        if (text == null) call.reject("Receipt text is required");
        else printText(call, text);
    }

    private void printText(PluginCall call, String text) {
        executor.execute(() -> {
            Exception failure = null;
            try {
                BluetoothSocket current = socket;
                if (current == null || !current.isConnected()) throw new IllegalStateException("No connected printer");
                OutputStream output = current.getOutputStream();
                try {
                    output.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    output.flush();
                } finally {
                    output.close();
                }
            } catch (Exception e) {
                failure = e;
            } finally {
                try { closeSocket(); } catch (Exception closeError) { if (failure == null) failure = closeError; }
            }
            if (failure == null) call.resolve();
            else call.reject("Unable to print receipt: " + messageOf(failure), failure);
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        executor.execute(() -> {
            try {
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
            getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasRequiredPermission() { return !needsConnectPermission(); }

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
        executor.execute(() -> { try { closeSocket(); } catch (Exception ignored) {} });
        executor.shutdown();
        super.handleOnDestroy();
    }
}
