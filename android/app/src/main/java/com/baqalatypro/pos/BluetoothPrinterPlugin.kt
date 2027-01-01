package com.baqalatypro.pos

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothSocket
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.Settings
import android.text.Layout
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.TextUtils
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.ActivityResult
import androidx.core.app.ActivityCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min

/**
 * Native Kotlin Capacitor plugin for real offline thermal Bluetooth printing on Android 10–15+.
 *
 * Root fix: explicit `name = "BluetoothPrinter"` on `@CapacitorPlugin` so Capacitor registers
 * this plugin under "BluetoothPrinter" (matching TS `registerPlugin('BluetoothPrinter')`),
 * instead of defaulting to the simple class name "BluetoothPrinterPlugin".
 */
@CapacitorPlugin(
    name = "BluetoothPrinter",
    permissions = [
        Permission(
            alias = "bluetoothConnect",
            strings = [Manifest.permission.BLUETOOTH_CONNECT],
        ),
        Permission(
            alias = "bluetoothScan",
            strings = [Manifest.permission.BLUETOOTH_SCAN],
        ),
        Permission(
            alias = "bluetoothLocation",
            strings = [
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            ],
        ),
    ],
)
class BluetoothPrinterPlugin : Plugin() {

    private data class PendingPrintPayload(
        val text: String,
        val address: String?,
        val widthMm: Int,
        val cutPaper: Boolean,
        val openDrawer: Boolean,
        val copies: Int,
        val barcodeText: String?,
        val qrText: String?,
        val boldHeader: Boolean,
    )

    companion object {
        private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private val ESC_POS_INIT = byteArrayOf(0x1B, 0x40)
        private val ESC_POS_FEED = byteArrayOf(0x0D, 0x0A, 0x0D, 0x0A, 0x0D, 0x0A)
        private val ESC_POS_CUT_PARTIAL = byteArrayOf(0x1D, 0x56, 0x42, 0x00)
        private val ESC_POS_CASH_DRAWER = byteArrayOf(0x1B, 0x70, 0x00, 0x19, 0xFA.toByte())
        private val ESC_POS_STATUS_PAPER = byteArrayOf(0x10, 0x04, 0x04)
        private const val BLUETOOTH_STATUS_CODES_SUCCESS = 0
        private const val DISCOVERY_TIMEOUT_MS = 8500L
        private const val PAIR_TIMEOUT_MS = 25000L
        private const val DEFAULT_TEST_RECEIPT =
            "================================\n" +
                "        بقالتي برو\n" +
                "      Baqalaty Pro POS\n" +
                "   اختبار الطباعة الحرارية\n" +
                "       Test Print OK!\n" +
                "================================\n"
    }

    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val pendingPrints = ConcurrentHashMap<String, PendingPrintPayload>()

    @Volatile
    private var socket: BluetoothSocket? = null

    @Volatile
    private var connectedDevice: BluetoothDevice? = null

    @Volatile
    private var activeGatt: BluetoothGatt? = null

    @Volatile
    private var activeGattWriteChar: BluetoothGattCharacteristic? = null

    @Volatile
    private var gattReady: Boolean = false

    @Volatile
    private var gattConnectLatch: CountDownLatch? = null

    @Volatile
    private var gattWriteLatch: CountDownLatch? = null

    @Volatile
    private var gattLastWriteOk: Boolean = false

    @Volatile
    private var lastConnectedAddress: String? = null

    @Volatile
    private var lastConnectedName: String? = null

    @Volatile
    private var lastConnectedTransport: String? = null

    private var activePrintWebView: WebView? = null
    private var discoveryReceiver: BroadcastReceiver? = null
    private var bleScanCallback: ScanCallback? = null
    private var activeBleScanner: BluetoothLeScanner? = null
    private var discoveryTimeoutRunnable: Runnable? = null
    private var pairReceiver: BroadcastReceiver? = null
    private var pairTimeoutRunnable: Runnable? = null

    // -------------------------------------------------------------------------
    // Status & Permissions
    // -------------------------------------------------------------------------

    @PluginMethod
    fun getConnectionStatus(call: PluginCall) {
        val adapter = resolveBluetoothAdapter()
        val supported = adapter != null
        val enabled = try {
            adapter?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        val rfcommConnected = isRfcommAlive()
        val bleConnected = activeGatt != null && gattReady && activeGattWriteChar != null
        val connected = rfcommConnected || bleConnected

        val result = JSObject()
        result.put("supported", supported)
        result.put("bluetoothEnabled", enabled)
        result.put("permissionGranted", hasRequiredConnectPermission())
        result.put("scanPermissionGranted", hasScanPermissionForCurrentSdk())
        result.put("sdkInt", Build.VERSION.SDK_INT)
        result.put("connected", connected)
        result.put(
            "transport",
            if (connected) (lastConnectedTransport ?: if (bleConnected) "ble" else "classic") else "",
        )
        result.put("name", if (connected) (lastConnectedName ?: "") else "")
        result.put("address", if (connected) (lastConnectedAddress ?: "") else "")
        result.put("bondState", currentConnectedBondState())
        call.resolve(result)
    }

    @PluginMethod
    fun requestEnableBluetooth(call: PluginCall) {
        val adapter = resolveBluetoothAdapter()
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device")
            return
        }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "enableAfterPermission")
            return
        }
        ensureBluetoothEnabled(call, "enableBluetoothOnlyResult") {
            call.resolve(JSObject().put("enabled", true))
        }
    }

    @PermissionCallback
    private fun enableAfterPermission(call: PluginCall) {
        if (!hasRequiredConnectPermission()) {
            rejectConnectPermissionDenied(call)
            return
        }
        ensureBluetoothEnabled(call, "enableBluetoothOnlyResult") {
            call.resolve(JSObject().put("enabled", true))
        }
    }

    @ActivityCallback
    private fun enableBluetoothOnlyResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val enabled = try {
            resolveBluetoothAdapter()?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        if (enabled) {
            call.resolve(JSObject().put("enabled", true))
        } else {
            call.reject("Bluetooth is disabled")
        }
    }

    /**
     * Exact Android sequence requested by merchant:
     * 1) Check adapter support
     * 2) Request runtime Bluetooth permissions (Android 12+)
     * 3) Ask Android system dialog to enable Bluetooth if OFF
     * 4) Open system Bluetooth pairing settings
     */
    @PluginMethod
    fun openBluetoothSettings(call: PluginCall) {
        val adapter = resolveBluetoothAdapter()
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device")
            return
        }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "openSettingsAfterPermission")
            return
        }
        ensureBluetoothEnabled(call, "openSettingsAfterEnable") {
            launchBluetoothSettingsScreen(call)
        }
    }

    @PermissionCallback
    private fun openSettingsAfterPermission(call: PluginCall) {
        if (!hasRequiredConnectPermission()) {
            rejectConnectPermissionDenied(call)
            return
        }
        ensureBluetoothEnabled(call, "openSettingsAfterEnable") {
            launchBluetoothSettingsScreen(call)
        }
    }

    @ActivityCallback
    private fun openSettingsAfterEnable(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val enabled = try {
            resolveBluetoothAdapter()?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        if (!enabled) {
            call.reject("Bluetooth is disabled")
            return
        }
        launchBluetoothSettingsScreen(call)
    }

    private fun launchBluetoothSettingsScreen(call: PluginCall) {
        val launch = Runnable {
            try {
                val opened = launchSettingsIntent(Settings.ACTION_BLUETOOTH_SETTINGS) ||
                    launchSettingsIntent(Settings.ACTION_WIRELESS_SETTINGS) ||
                    launchSettingsIntent(Settings.ACTION_SETTINGS)
                if (!opened) {
                    call.reject("Unable to open Bluetooth settings")
                    return@Runnable
                }
                call.resolve(JSObject().put("opened", true))
            } catch (e: Exception) {
                call.reject("Unable to open Bluetooth settings: ${messageOf(e)}", e)
            }
        }
        val act = activity
        if (act != null) act.runOnUiThread(launch) else launch.run()
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        val launch = Runnable {
            try {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                val act = activity
                if (act != null) act.startActivity(intent) else context.startActivity(intent)
                call.resolve(JSObject().put("opened", true))
            } catch (e: Exception) {
                call.reject("Unable to open app settings: ${messageOf(e)}", e)
            }
        }
        val act = activity
        if (act != null) act.runOnUiThread(launch) else launch.run()
    }

    private fun launchSettingsIntent(action: String): Boolean {
        return try {
            val ctx = context ?: return false
            val intent = Intent(action)
            val act = activity
            if (act != null) {
                act.startActivity(intent)
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(intent)
            }
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }

    // -------------------------------------------------------------------------
    // Paired Devices & Real Discovery (Classic + BLE)
    // -------------------------------------------------------------------------

    @PluginMethod
    fun listPairedDevices(call: PluginCall) {
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "listAfterPermission")
        } else {
            ensureBluetoothEnabled(call, "enableBluetoothForListResult") {
                listPairedInternal(call)
            }
        }
    }

    @PermissionCallback
    private fun listAfterPermission(call: PluginCall) {
        if (hasRequiredConnectPermission()) {
            ensureBluetoothEnabled(call, "enableBluetoothForListResult") {
                listPairedInternal(call)
            }
        } else {
            rejectConnectPermissionDenied(call)
        }
    }

    @ActivityCallback
    private fun enableBluetoothForListResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val enabled = try {
            resolveBluetoothAdapter()?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        if (enabled) listPairedInternal(call) else call.reject("Bluetooth is disabled")
    }

    @SuppressLint("MissingPermission")
    private fun listPairedInternal(call: PluginCall) {
        executor.execute {
            try {
                val adapter = resolveBluetoothAdapter()
                    ?: throw IllegalStateException("Bluetooth is not supported on this device")
                if (!adapter.isEnabled) throw IllegalStateException("Bluetooth is disabled")

                val devices = JSArray()
                val paired = adapter.bondedDevices
                if (paired != null) {
                    for (device in paired) {
                        val address = device.address
                        if (address.isNullOrBlank()) continue
                        devices.put(buildDeviceJson(device, paired = true))
                    }
                }
                call.resolve(JSObject().put("devices", devices))
            } catch (e: SecurityException) {
                rejectConnectPermissionDenied(call)
            } catch (e: Exception) {
                call.reject("Unable to list paired Bluetooth devices: ${messageOf(e)}", e)
            }
        }
    }

    @PluginMethod
    fun discoverPrinters(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val aliases = mutableListOf<String>()
            if (!hasRequiredConnectPermission()) aliases.add("bluetoothConnect")
            if (!hasRequiredScanPermission()) aliases.add("bluetoothScan")
            if (aliases.isNotEmpty()) {
                requestPermissionForAliases(aliases.toTypedArray(), call, "discoverAfterPermission")
                return
            }
        } else if (!hasLegacyLocationPermission()) {
            requestPermissionForAlias("bluetoothLocation", call, "discoverAfterPermission")
            return
        }
        ensureBluetoothEnabled(call, "enableBluetoothForDiscoverResult") {
            startDiscoveryInternal(call)
        }
    }

    @PermissionCallback
    private fun discoverAfterPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (!hasRequiredConnectPermission()) {
                rejectConnectPermissionDenied(call)
                return
            }
            if (!hasRequiredScanPermission()) {
                // Still show already-paired devices gracefully if only scan was denied
                ensureBluetoothEnabled(call, "enableBluetoothForListResult") {
                    listPairedInternal(call)
                }
                return
            }
        } else if (!hasLegacyLocationPermission()) {
            // Android 10/11: location denied => cannot discover new nearby devices,
            // gracefully list already-paired printers instead of crashing.
            ensureBluetoothEnabled(call, "enableBluetoothForListResult") {
                listPairedInternal(call)
            }
            return
        }
        ensureBluetoothEnabled(call, "enableBluetoothForDiscoverResult") {
            startDiscoveryInternal(call)
        }
    }

    @ActivityCallback
    private fun enableBluetoothForDiscoverResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val enabled = try {
            resolveBluetoothAdapter()?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        if (enabled) startDiscoveryInternal(call) else call.reject("Bluetooth is disabled")
    }

    @SuppressLint("MissingPermission")
    private fun startDiscoveryInternal(call: PluginCall) {
        val adapter = resolveBluetoothAdapter()
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device")
            return
        }
        val enabled = try {
            adapter.isEnabled
        } catch (_: SecurityException) {
            false
        }
        if (!enabled) {
            call.reject("Bluetooth is disabled")
            return
        }

        stopDiscoveryInternal()
        val found = LinkedHashMap<String, JSObject>()

        try {
            adapter.bondedDevices?.forEach { device ->
                val addr = device.address
                if (!addr.isNullOrBlank()) {
                    val obj = buildDeviceJson(device, paired = true)
                    found[addr] = obj
                }
            }
        } catch (_: SecurityException) {}

        var resolved = false
        val finish = Runnable {
            if (resolved) return@Runnable
            resolved = true
            try {
                if (adapter.isDiscovering) adapter.cancelDiscovery()
            } catch (_: SecurityException) {}
            stopDiscoveryInternal()
            val devices = JSArray()
            found.values.forEach { devices.put(it) }
            call.resolve(JSObject().put("devices", devices))
        }

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                val action = intent?.action ?: return
                when (action) {
                    BluetoothDevice.ACTION_FOUND -> {
                        val device: BluetoothDevice? =
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                            } else {
                                @Suppress("DEPRECATION")
                                intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                            }
                        if (device == null) return
                        val addr = device.address ?: return
                        if (addr.isBlank() || found.containsKey(addr)) return
                        val obj = buildDeviceJson(
                            device,
                            paired = device.bondState == BluetoothDevice.BOND_BONDED,
                        )
                        found[addr] = obj
                        notifyListeners("deviceFound", obj)
                    }
                    BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> finish.run()
                }
            }
        }
        discoveryReceiver = receiver

        val filter = IntentFilter().apply {
            addAction(BluetoothDevice.ACTION_FOUND)
            addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
        }
        val ctx = context
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ctx.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
        } else {
            ctx.registerReceiver(receiver, filter)
        }

        // Parallel BLE scan for dual-mode / BLE thermal printers
        try {
            val scanner = adapter.bluetoothLeScanner
            if (scanner != null && hasScanPermissionForCurrentSdk()) {
                activeBleScanner = scanner
                val callback = object : ScanCallback() {
                    override fun onScanResult(callbackType: Int, result: ScanResult?) {
                        val dev = result?.device ?: return
                        val addr = dev.address ?: return
                        if (addr.isBlank() || found.containsKey(addr)) return
                        var name = safeName(dev)
                        if (name.isEmpty()) {
                            name = result.scanRecord?.deviceName?.trim().orEmpty()
                        }
                        if (name.isEmpty()) return
                        val obj = JSObject().apply {
                            put("name", name)
                            put("address", addr)
                            put("transport", "ble")
                            put("paired", dev.bondState == BluetoothDevice.BOND_BONDED)
                            put("bondState", bondStateLabel(dev.bondState))
                            put("connected", isDeviceCurrentlyConnected(addr))
                        }
                        found[addr] = obj
                        notifyListeners("deviceFound", obj)
                    }
                }
                bleScanCallback = callback
                scanner.startScan(callback)
            }
        } catch (_: Exception) {}

        try {
            if (adapter.isDiscovering) adapter.cancelDiscovery()
            val started = adapter.startDiscovery()
            if (!started && bleScanCallback == null) {
                finish.run()
                return
            }
            discoveryTimeoutRunnable = finish
            mainHandler.postDelayed(finish, DISCOVERY_TIMEOUT_MS)
        } catch (_: SecurityException) {
            if (bleScanCallback == null) {
                finish.run()
            } else {
                discoveryTimeoutRunnable = finish
                mainHandler.postDelayed(finish, DISCOVERY_TIMEOUT_MS)
            }
        }
    }

    @PluginMethod
    fun stopDiscovery(call: PluginCall) {
        stopDiscoveryInternal()
        call.resolve(JSObject().put("stopped", true))
    }

    @SuppressLint("MissingPermission")
    private fun stopDiscoveryInternal() {
        discoveryTimeoutRunnable?.let {
            mainHandler.removeCallbacks(it)
            discoveryTimeoutRunnable = null
        }
        try {
            val adapter = resolveBluetoothAdapter()
            if (adapter != null && adapter.isDiscovering) {
                adapter.cancelDiscovery()
            }
        } catch (_: SecurityException) {}

        val cb = bleScanCallback
        val scanner = activeBleScanner
        if (cb != null && scanner != null) {
            try {
                scanner.stopScan(cb)
            } catch (_: Exception) {}
        }
        bleScanCallback = null
        activeBleScanner = null

        discoveryReceiver?.let {
            try {
                context.unregisterReceiver(it)
            } catch (_: Exception) {}
            discoveryReceiver = null
        }
    }

    // -------------------------------------------------------------------------
    // Real Pairing (createBond) & Real RFCOMM/SPP + BLE Connection
    // -------------------------------------------------------------------------

    @PluginMethod
    fun pairDevice(call: PluginCall) {
        val address = call.getString("address")?.trim()?.uppercase().orEmpty()
        if (!isValidMac(address)) {
            call.reject("Invalid Bluetooth MAC address")
            return
        }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "pairAfterPermission")
            return
        }
        ensureBluetoothEnabled(call, "enableBluetoothForPairResult") {
            pairDeviceInternal(call, address)
        }
    }

    @PermissionCallback
    private fun pairAfterPermission(call: PluginCall) {
        if (!hasRequiredConnectPermission()) {
            rejectConnectPermissionDenied(call)
            return
        }
        val address = call.getString("address")?.trim()?.uppercase().orEmpty()
        if (!isValidMac(address)) {
            call.reject("Invalid Bluetooth MAC address")
            return
        }
        ensureBluetoothEnabled(call, "enableBluetoothForPairResult") {
            pairDeviceInternal(call, address)
        }
    }

    @ActivityCallback
    private fun enableBluetoothForPairResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val address = call.getString("address")?.trim()?.uppercase().orEmpty()
        val enabled = try {
            resolveBluetoothAdapter()?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        if (!enabled) {
            call.reject("Bluetooth is disabled")
            return
        }
        if (!isValidMac(address)) {
            call.reject("Invalid Bluetooth MAC address")
            return
        }
        pairDeviceInternal(call, address)
    }

    @SuppressLint("MissingPermission")
    private fun pairDeviceInternal(call: PluginCall, address: String) {
        val adapter = resolveBluetoothAdapter()
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device")
            return
        }
        stopDiscoveryInternal()
        clearPairReceiver()

        try {
            val device = adapter.getRemoteDevice(address)
            if (device.bondState == BluetoothDevice.BOND_BONDED) {
                call.resolve(buildDeviceJson(device, paired = true))
                return
            }

            var done = false
            val timeout = Runnable {
                if (done) return@Runnable
                done = true
                clearPairReceiver()
                call.reject("Pairing timed out. Ensure the printer is on and accept the pairing prompt (PIN 0000 or 1234).")
            }
            pairTimeoutRunnable = timeout

            val receiver = object : BroadcastReceiver() {
                override fun onReceive(ctx: Context?, intent: Intent?) {
                    if (intent?.action != BluetoothDevice.ACTION_BOND_STATE_CHANGED) return
                    val dev: BluetoothDevice? =
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                        } else {
                            @Suppress("DEPRECATION")
                            intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                        }
                    if (dev == null || !dev.address.equals(address, ignoreCase = true)) return
                    val state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.ERROR)
                    if (state == BluetoothDevice.BOND_BONDED && !done) {
                        done = true
                        clearPairReceiver()
                        call.resolve(buildDeviceJson(dev, paired = true))
                    } else if (state == BluetoothDevice.BOND_NONE && !done) {
                        val prev = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, BluetoothDevice.ERROR)
                        if (prev == BluetoothDevice.BOND_BONDING) {
                            done = true
                            clearPairReceiver()
                            call.reject("Pairing was rejected or failed")
                        }
                    }
                }
            }
            pairReceiver = receiver

            val filter = IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
            } else {
                context.registerReceiver(receiver, filter)
            }

            val initiated = device.createBond()
            if (!initiated) {
                done = true
                clearPairReceiver()
                call.reject("Unable to initiate Bluetooth pairing with this printer")
                return
            }
            mainHandler.postDelayed(timeout, PAIR_TIMEOUT_MS)
        } catch (e: SecurityException) {
            clearPairReceiver()
            rejectConnectPermissionDenied(call)
        } catch (e: Exception) {
            clearPairReceiver()
            call.reject("Pairing failed: ${messageOf(e)}", e)
        }
    }

    private fun clearPairReceiver() {
        pairTimeoutRunnable?.let {
            mainHandler.removeCallbacks(it)
            pairTimeoutRunnable = null
        }
        pairReceiver?.let {
            try {
                context.unregisterReceiver(it)
            } catch (_: Exception) {}
            pairReceiver = null
        }
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        val address = call.getString("address")?.trim()?.uppercase().orEmpty()
        if (!isValidMac(address)) {
            call.reject("A valid Bluetooth MAC address is required")
            return
        }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "connectAfterPermission")
        } else {
            ensureBluetoothEnabled(call, "enableBluetoothForConnectResult") {
                connectToAddress(call, address)
            }
        }
    }

    @PermissionCallback
    private fun connectAfterPermission(call: PluginCall) {
        if (!hasRequiredConnectPermission()) {
            rejectConnectPermissionDenied(call)
            return
        }
        val address = call.getString("address")?.trim()?.uppercase().orEmpty()
        if (!isValidMac(address)) {
            call.reject("A valid Bluetooth MAC address is required")
            return
        }
        ensureBluetoothEnabled(call, "enableBluetoothForConnectResult") {
            connectToAddress(call, address)
        }
    }

    @ActivityCallback
    private fun enableBluetoothForConnectResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val address = call.getString("address")?.trim()?.uppercase().orEmpty()
        val enabled = try {
            resolveBluetoothAdapter()?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        if (!enabled) {
            call.reject("Bluetooth is disabled")
            return
        }
        connectToAddress(call, address)
    }

    private fun connectToAddress(call: PluginCall, address: String) {
        executor.execute {
            try {
                stopDiscoveryInternal()
                closeConnections()
                ensurePrinterConnected(address)
                val result = JSObject().apply {
                    put("name", lastConnectedName ?: address)
                    put("address", lastConnectedAddress ?: address)
                    put("transport", lastConnectedTransport ?: "classic")
                    put("connected", true)
                    put("bondState", currentConnectedBondState())
                    put("paired", currentConnectedBondState() == "paired")
                }
                call.resolve(result)
            } catch (e: SecurityException) {
                rejectConnectPermissionDenied(call)
            } catch (e: Exception) {
                closeConnections()
                call.reject("Unable to connect to Bluetooth printer: ${messageOf(e)}", e)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun openSocketWithFallback(device: BluetoothDevice): BluetoothSocket {
        var lastError: Exception? = null
        // 1) Standard secure SPP/RFCOMM
        try {
            val s = device.createRfcommSocketToServiceRecord(SPP_UUID)
            s.connect()
            return s
        } catch (e: Exception) {
            lastError = e
        }
        // 2) Insecure SPP/RFCOMM (common on budget XP-58 / RPP02N thermal printers)
        try {
            val s = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
            s.connect()
            return s
        } catch (e: Exception) {
            lastError = e
        }
        // 3) Reflection RFCOMM channel 1 fallback (widely used for legacy printers)
        try {
            val m = device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
            val s = m.invoke(device, 1) as? BluetoothSocket
            if (s != null) {
                s.connect()
                return s
            }
        } catch (e: Exception) {
            lastError = e
        }
        throw lastError ?: IllegalStateException("Printer does not support SPP/RFCOMM thermal protocol")
    }

    @SuppressLint("MissingPermission")
    private fun connectBleGatt(device: BluetoothDevice): Boolean {
        closeGatt()
        val latch = CountDownLatch(1)
        gattConnectLatch = latch
        gattReady = false

        val callback = object : BluetoothGattCallback() {
            override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    try {
                        gatt.discoverServices()
                    } catch (_: SecurityException) {
                        gattReady = false
                        latch.countDown()
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                    gattReady = false
                    latch.countDown()
                }
            }

            override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
                if (status == BluetoothGatt.GATT_SUCCESS) {
                    val foundChar = findWritableCharacteristic(gatt)
                    if (foundChar != null) {
                        activeGattWriteChar = foundChar
                        gattReady = true
                    }
                }
                latch.countDown()
            }

            override fun onCharacteristicWrite(
                gatt: BluetoothGatt,
                characteristic: BluetoothGattCharacteristic,
                status: Int,
            ) {
                gattLastWriteOk = (status == BluetoothGatt.GATT_SUCCESS)
                gattWriteLatch?.countDown()
            }
        }

        return try {
            activeGatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
            latch.await(8, TimeUnit.SECONDS)
            gattReady && activeGattWriteChar != null
        } catch (_: Exception) {
            closeGatt()
            false
        } finally {
            gattConnectLatch = null
        }
    }

    private fun findWritableCharacteristic(gatt: BluetoothGatt): BluetoothGattCharacteristic? {
        val services: List<BluetoothGattService> = gatt.services ?: return null
        var fallback: BluetoothGattCharacteristic? = null
        for (svc in services) {
            val chars = svc.characteristics ?: continue
            for (ch in chars) {
                val props = ch.properties
                val writeNoResp = (props and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
                val write = (props and BluetoothGattCharacteristic.PROPERTY_WRITE) != 0
                if (writeNoResp) return ch
                if (write && fallback == null) fallback = ch
            }
        }
        return fallback
    }

    @SuppressLint("MissingPermission")
    private fun ensurePrinterConnected(fallbackAddress: String?) {
        val target = fallbackAddress?.trim()?.uppercase()?.takeIf { it.isNotEmpty() }
            ?: lastConnectedAddress
        if (target.isNullOrBlank()) {
            throw IllegalStateException("No connected printer")
        }
        if (isRfcommAlive() && target.equals(lastConnectedAddress, ignoreCase = true)) {
            return
        }
        if (activeGatt != null && gattReady && activeGattWriteChar != null &&
            target.equals(lastConnectedAddress, ignoreCase = true)
        ) {
            return
        }

        val adapter = resolveBluetoothAdapter()
            ?: throw IllegalStateException("Bluetooth is not supported on this device")
        if (!adapter.isEnabled) throw IllegalStateException("Bluetooth is disabled")

        try {
            if (adapter.isDiscovering) adapter.cancelDiscovery()
        } catch (_: SecurityException) {}

        closeConnections()
        val device = adapter.getRemoteDevice(target)
        val resolvedName = safeName(device).ifEmpty { target }

        if (device.type == BluetoothDevice.DEVICE_TYPE_LE) {
            if (connectBleGatt(device)) {
                connectedDevice = device
                lastConnectedAddress = device.address
                lastConnectedName = resolvedName
                lastConnectedTransport = "ble"
                return
            }
        }

        try {
            val newSocket = openSocketWithFallback(device)
            socket = newSocket
            connectedDevice = device
            lastConnectedAddress = device.address
            lastConnectedName = resolvedName
            lastConnectedTransport = "classic"
        } catch (classicErr: Exception) {
            if (connectBleGatt(device)) {
                connectedDevice = device
                lastConnectedAddress = device.address
                lastConnectedName = resolvedName
                lastConnectedTransport = "ble"
                return
            }
            throw classicErr
        }
    }

    // -------------------------------------------------------------------------
    // Printing (ESC/POS RTL Arabic Raster, 58mm/80mm, Barcode, Cut, Cash Drawer)
    // -------------------------------------------------------------------------

    @PluginMethod
    fun print(call: PluginCall) {
        val text = call.getString("text")
        if (text.isNullOrEmpty()) {
            call.reject("Receipt text is required")
            return
        }
        val payload = PendingPrintPayload(
            text = text,
            address = call.getString("address")?.trim()?.takeIf { it.isNotEmpty() },
            widthMm = parseWidthMm(call.getInt("widthMm", 58)),
            cutPaper = call.getBoolean("cutPaper", false) ?: false,
            openDrawer = call.getBoolean("openDrawer", false) ?: false,
            copies = (call.getInt("copies", 1) ?: 1).coerceIn(1, 5),
            barcodeText = call.getString("barcodeText")?.trim()?.takeIf { it.isNotEmpty() },
            qrText = call.getString("qrText")?.trim()?.takeIf { it.isNotEmpty() },
            boldHeader = call.getBoolean("boldHeader", true) ?: true,
        )
        if (needsConnectPermission()) {
            pendingPrints[call.callbackId] = payload
            requestPermissionForAlias("bluetoothConnect", call, "printAfterPermission")
        } else {
            ensureBluetoothEnabled(call, "enableBluetoothForPrintResult") {
                executePrint(call, payload)
            }
        }
    }

    @PluginMethod
    fun testPrint(call: PluginCall) {
        val customText = call.getString("text")
        val payload = PendingPrintPayload(
            text = if (!customText.isNullOrBlank()) customText else DEFAULT_TEST_RECEIPT,
            address = call.getString("address")?.trim()?.takeIf { it.isNotEmpty() },
            widthMm = parseWidthMm(call.getInt("widthMm", 58)),
            cutPaper = call.getBoolean("cutPaper", false) ?: false,
            openDrawer = false,
            copies = 1,
            barcodeText = "BAQALATY-TEST",
            qrText = null,
            boldHeader = true,
        )
        if (needsConnectPermission()) {
            pendingPrints[call.callbackId] = payload
            requestPermissionForAlias("bluetoothConnect", call, "printAfterPermission")
        } else {
            ensureBluetoothEnabled(call, "enableBluetoothForPrintResult") {
                executePrint(call, payload)
            }
        }
    }

    @PluginMethod
    fun openCashDrawer(call: PluginCall) {
        val address = call.getString("address")?.trim()?.takeIf { it.isNotEmpty() }
        if (needsConnectPermission()) {
            requestPermissionForAlias("bluetoothConnect", call, "openDrawerAfterPermission")
            return
        }
        executor.execute {
            try {
                ensurePrinterConnected(address)
                writeRawBytesOverCurrentTransport(ESC_POS_CASH_DRAWER)
                call.resolve(JSObject().put("opened", true))
            } catch (e: Exception) {
                call.reject("Unable to open cash drawer: ${messageOf(e)}", e)
            }
        }
    }

    @PermissionCallback
    private fun openDrawerAfterPermission(call: PluginCall) {
        if (!hasRequiredConnectPermission()) {
            rejectConnectPermissionDenied(call)
            return
        }
        val address = call.getString("address")?.trim()?.takeIf { it.isNotEmpty() }
        executor.execute {
            try {
                ensurePrinterConnected(address)
                writeRawBytesOverCurrentTransport(ESC_POS_CASH_DRAWER)
                call.resolve(JSObject().put("opened", true))
            } catch (e: Exception) {
                call.reject("Unable to open cash drawer: ${messageOf(e)}", e)
            }
        }
    }

    @PermissionCallback
    private fun printAfterPermission(call: PluginCall) {
        val saved = pendingPrints.remove(call.callbackId)
        if (!hasRequiredConnectPermission()) {
            rejectConnectPermissionDenied(call)
            return
        }
        val payload = saved ?: PendingPrintPayload(
            text = call.getString("text")?.takeIf { it.isNotBlank() } ?: DEFAULT_TEST_RECEIPT,
            address = call.getString("address")?.trim()?.takeIf { it.isNotEmpty() },
            widthMm = parseWidthMm(call.getInt("widthMm", 58)),
            cutPaper = call.getBoolean("cutPaper", false) ?: false,
            openDrawer = call.getBoolean("openDrawer", false) ?: false,
            copies = (call.getInt("copies", 1) ?: 1).coerceIn(1, 5),
            barcodeText = call.getString("barcodeText")?.trim()?.takeIf { it.isNotEmpty() },
            qrText = call.getString("qrText")?.trim()?.takeIf { it.isNotEmpty() },
            boldHeader = true,
        )
        executePrint(call, payload)
    }

    @ActivityCallback
    private fun enableBluetoothForPrintResult(call: PluginCall?, result: ActivityResult?) {
        if (call == null) return
        val enabled = try {
            resolveBluetoothAdapter()?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        if (!enabled) {
            call.reject("Bluetooth is disabled")
            return
        }
        val saved = pendingPrints.remove(call.callbackId) ?: PendingPrintPayload(
            text = call.getString("text")?.takeIf { it.isNotBlank() } ?: DEFAULT_TEST_RECEIPT,
            address = call.getString("address")?.trim()?.takeIf { it.isNotEmpty() },
            widthMm = parseWidthMm(call.getInt("widthMm", 58)),
            cutPaper = call.getBoolean("cutPaper", false) ?: false,
            openDrawer = call.getBoolean("openDrawer", false) ?: false,
            copies = (call.getInt("copies", 1) ?: 1).coerceIn(1, 5),
            barcodeText = call.getString("barcodeText")?.trim()?.takeIf { it.isNotEmpty() },
            qrText = call.getString("qrText")?.trim()?.takeIf { it.isNotEmpty() },
            boldHeader = true,
        )
        executePrint(call, saved)
    }

    private fun executePrint(call: PluginCall, payload: PendingPrintPayload) {
        executor.execute {
            try {
                val normalized = payload.text.replace("\r\n", "\n")
                val nonAscii = containsNonAscii(normalized)
                val bodyBytes = if (nonAscii || payload.barcodeText != null) {
                    renderTextToEscPosRaster(
                        text = normalized,
                        widthMm = payload.widthMm,
                        barcodeText = payload.barcodeText,
                        boldHeader = payload.boldHeader,
                    )
                } else {
                    normalized.replace("\n", "\r\n").toByteArray(StandardCharsets.UTF_8)
                }

                val out = ByteArrayOutputStream()
                repeat(payload.copies) {
                    out.write(ESC_POS_INIT)
                    out.write(bodyBytes)
                    if (!payload.qrText.isNullOrBlank()) {
                        writeSafeQrCodeEscPos(out, payload.qrText)
                    }
                    out.write(ESC_POS_FEED)
                    if (payload.cutPaper) {
                        out.write(ESC_POS_CUT_PARTIAL)
                    }
                }
                if (payload.openDrawer) {
                    out.write(ESC_POS_CASH_DRAWER)
                }
                val finalBytes = out.toByteArray()

                ensurePrinterConnected(payload.address)
                val paperOut = checkPaperOutBestEffort()
                if (paperOut) {
                    throw IllegalStateException("Printer is out of paper")
                }

                try {
                    writeRawBytesOverCurrentTransport(finalBytes)
                } catch (_: Exception) {
                    // One clean reconnect retry in case cached RFCOMM socket went stale
                    closeConnections()
                    ensurePrinterConnected(payload.address)
                    writeRawBytesOverCurrentTransport(finalBytes)
                }

                val res = JSObject().apply {
                    put("printed", true)
                    put("rasterized", nonAscii || payload.barcodeText != null)
                    put("copies", payload.copies)
                    put("address", lastConnectedAddress ?: "")
                    put("name", lastConnectedName ?: "")
                    put("transport", lastConnectedTransport ?: "classic")
                }
                call.resolve(res)
            } catch (e: SecurityException) {
                rejectConnectPermissionDenied(call)
            } catch (e: Exception) {
                try {
                    closeConnections()
                } catch (_: Exception) {}
                call.reject("Unable to print receipt: ${messageOf(e)}", e)
            }
        }
    }

    /**
     * Non-blocking best-effort check for ESC/POS paper sensor (`DLE EOT 4`).
     * Never fails on one-way printers that don't echo status bytes.
     */
    private fun checkPaperOutBestEffort(): Boolean {
        val activeSocket = socket ?: return false
        if (!activeSocket.isConnected) return false
        return try {
            val out = activeSocket.outputStream
            val input = activeSocket.inputStream
            out.write(ESC_POS_STATUS_PAPER)
            out.flush()
            Thread.sleep(60)
            if (input.available() > 0) {
                val status = input.read()
                // Bits 5 & 6 set (0x60) indicate paper roll end sensor triggered
                status != -1 && (status and 0x60) == 0x60
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun writeSafeQrCodeEscPos(out: ByteArrayOutputStream, data: String) {
        try {
            val bytes = data.toByteArray(StandardCharsets.UTF_8)
            if (bytes.isEmpty() || bytes.size > 400) return
            // Center alignment
            out.write(byteArrayOf(0x1B, 0x61, 0x01))
            // Model 2
            out.write(byteArrayOf(0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00))
            // Module size 5
            out.write(byteArrayOf(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x05))
            // Error correction L
            out.write(byteArrayOf(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x30))
            // Store data
            val storeLen = bytes.size + 3
            val pL = (storeLen and 0xFF).toByte()
            val pH = ((storeLen shr 8) and 0xFF).toByte()
            out.write(byteArrayOf(0x1D, 0x28, 0x6B, pL, pH, 0x31, 0x50, 0x30))
            out.write(bytes)
            // Print QR
            out.write(byteArrayOf(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30))
            out.write(byteArrayOf(0x0D, 0x0A))
        } catch (_: Exception) {
            // Silently ignore on printers that don't support native QR
        }
    }

    private fun writeRawBytesOverCurrentTransport(payload: ByteArray) {
        val activeSocket = socket
        if (activeSocket != null && activeSocket.isConnected) {
            val output = activeSocket.outputStream
            val chunkSize = 512
            var offset = 0
            while (offset < payload.size) {
                val len = min(chunkSize, payload.size - offset)
                output.write(payload, offset, len)
                output.flush()
                offset += len
                if (payload.size > chunkSize) {
                    try {
                        Thread.sleep(12)
                    } catch (_: InterruptedException) {}
                }
            }
            try {
                Thread.sleep(180)
            } catch (_: InterruptedException) {}
            return
        }

        val gatt = activeGatt
        val ch = activeGattWriteChar
        if (gatt != null && gattReady && ch != null) {
            val writeType =
                if ((ch.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0) {
                    BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                } else {
                    BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                }
            val chunkSize = 20
            var offset = 0
            while (offset < payload.size) {
                val len = min(chunkSize, payload.size - offset)
                val chunk = payload.copyOfRange(offset, offset + len)
                val wl = CountDownLatch(1)
                gattWriteLatch = wl
                gattLastWriteOk = false
                val initiated = writeGattChunk(gatt, ch, chunk, writeType)
                if (!initiated) throw IOException("BLE GATT write failed to start")
                wl.await(2, TimeUnit.SECONDS)
                if (!gattLastWriteOk && writeType == BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) {
                    throw IOException("BLE GATT write failed")
                }
                Thread.sleep(15)
                offset += len
            }
            return
        }

        throw IllegalStateException("No connected printer")
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun writeGattChunk(
        gatt: BluetoothGatt,
        ch: BluetoothGattCharacteristic,
        chunk: ByteArray,
        writeType: Int,
    ): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            gatt.writeCharacteristic(ch, chunk, writeType) == BLUETOOTH_STATUS_CODES_SUCCESS
        } else {
            ch.writeType = writeType
            ch.value = chunk
            gatt.writeCharacteristic(ch)
        }
    }

    // -------------------------------------------------------------------------
    // Android PrintManager (System Print / PDF fallback — always works offline)
    // -------------------------------------------------------------------------

    @PluginMethod
    fun systemPrint(call: PluginCall) {
        val jobName = call.getString("jobName")?.takeIf { it.isNotBlank() } ?: "Baqalaty Pro Receipt"
        val widthMm = parseWidthMm(call.getInt("widthMm", 58))
        val providedHtml = call.getString("html")
        val providedText = call.getString("text")
        val htmlContent = if (!providedHtml.isNullOrBlank()) {
            providedHtml
        } else {
            buildPrintableReceiptHtml(providedText?.takeIf { it.isNotBlank() } ?: DEFAULT_TEST_RECEIPT, widthMm)
        }

        val act = activity
        if (act == null) {
            call.reject("No active Android screen available for printing")
            return
        }

        act.runOnUiThread {
            try {
                val printWebView = WebView(act).apply {
                    settings.javaScriptEnabled = false
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                }
                activePrintWebView = printWebView

                var handled = false
                printWebView.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = true

                    override fun onPageFinished(view: WebView?, url: String?) {
                        if (handled) return
                        handled = true
                        try {
                            val printManager = act.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                            if (printManager == null) {
                                activePrintWebView = null
                                call.reject("Android print service is unavailable on this device")
                                return
                            }
                            val adapter = printWebView.createPrintDocumentAdapter(jobName)
                            val mediaSize = if (widthMm >= 72) {
                                PrintAttributes.MediaSize("ROLL_80", "80mm", 3150, 8270)
                            } else {
                                PrintAttributes.MediaSize("ROLL_58", "58mm", 2280, 7870)
                            }
                            val attrs = PrintAttributes.Builder()
                                .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME)
                                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                .setMediaSize(mediaSize)
                                .build()
                            printManager.print(jobName, adapter, attrs)
                            call.resolve(JSObject().put("started", true))
                        } catch (e: Exception) {
                            activePrintWebView = null
                            call.reject("Unable to launch Android print dialog: ${messageOf(e)}", e)
                        }
                    }
                }
                printWebView.loadDataWithBaseURL(null, htmlContent, "text/html", "UTF-8", null)
            } catch (e: Exception) {
                activePrintWebView = null
                call.reject("Unable to prepare receipt for printing: ${messageOf(e)}", e)
            }
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        executor.execute {
            try {
                lastConnectedAddress = null
                lastConnectedName = null
                lastConnectedTransport = null
                closeConnections()
                call.resolve(JSObject().put("disconnected", true))
            } catch (e: Exception) {
                call.reject("Unable to disconnect printer", e)
            }
        }
    }

    // -------------------------------------------------------------------------
    // Arabic RTL ESC/POS GS v 0 Raster Rendering + Crisp Reference Barcode
    // -------------------------------------------------------------------------

    private fun renderTextToEscPosRaster(
        text: String,
        widthMm: Int,
        barcodeText: String?,
        boldHeader: Boolean,
    ): ByteArray {
        val canvasWidth = if (widthMm >= 72) 576 else 384
        val paddingX = 12
        val paddingY = 12
        val contentWidth = canvasWidth - (paddingX * 2)
        val textSize = if (widthMm >= 72) 25f else 22f

        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            this.textSize = textSize
            typeface = Typeface.create(Typeface.DEFAULT, if (boldHeader) Typeface.BOLD else Typeface.NORMAL)
        }

        val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, contentWidth)
            .setAlignment(Layout.Alignment.ALIGN_CENTER)
            .setTextDirection(TextDirectionHeuristics.RTL)
            .setLineSpacing(4f, 1.06f)
            .setIncludePad(true)
            .build()

        val barcodeHeight = if (!barcodeText.isNullOrBlank()) 64 else 0
        val totalHeight = max(32, layout.height + paddingY * 2 + barcodeHeight)
        val bitmap = Bitmap.createBitmap(canvasWidth, totalHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        canvas.save()
        canvas.translate(paddingX.toFloat(), paddingY.toFloat())
        layout.draw(canvas)
        canvas.restore()

        if (!barcodeText.isNullOrBlank()) {
            drawSimpleReferenceBarcode(canvas, barcodeText, canvasWidth, layout.height + paddingY + 8)
        }

        try {
            val bytesPerRow = (canvasWidth + 7) / 8
            val pixels = IntArray(canvasWidth * totalHeight)
            bitmap.getPixels(pixels, 0, canvasWidth, 0, 0, canvasWidth, totalHeight)

            val out = ByteArrayOutputStream()
            val maxBandRows = 160
            var startY = 0
            while (startY < totalHeight) {
                val bandHeight = min(maxBandRows, totalHeight - startY)
                // ESC/POS GS v 0 raster bit image header
                out.write(0x1D)
                out.write(0x76)
                out.write(0x30)
                out.write(0x00)
                out.write(bytesPerRow and 0xFF)
                out.write((bytesPerRow shr 8) and 0xFF)
                out.write(bandHeight and 0xFF)
                out.write((bandHeight shr 8) and 0xFF)

                for (y in 0 until bandHeight) {
                    val rowOffset = (startY + y) * canvasWidth
                    for (byteX in 0 until bytesPerRow) {
                        var b = 0
                        for (bit in 0 until 8) {
                            val x = byteX * 8 + bit
                            if (x < canvasWidth) {
                                val px = pixels[rowOffset + x]
                                val lum = ((px shr 16) and 0xFF) * 30 +
                                    ((px shr 8) and 0xFF) * 59 +
                                    (px and 0xFF) * 11
                                if (lum < 16500) {
                                    b = b or (0x80 shr bit)
                                }
                            }
                        }
                        out.write(b)
                    }
                }
                startY += maxBandRows
            }
            return out.toByteArray()
        } finally {
            bitmap.recycle()
        }
    }

    private fun drawSimpleReferenceBarcode(canvas: Canvas, value: String, canvasWidth: Int, topY: Int) {
        val barPaint = Paint().apply { color = Color.BLACK }
        val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            textSize = 18f
            textAlign = Paint.Align.CENTER
            typeface = Typeface.MONOSPACE
        }
        val clean = value.trim()
        if (clean.isEmpty()) return
        val maxBarsWidth = (canvasWidth * 0.72f).toInt()
        val startX = (canvasWidth - maxBarsWidth) / 2f
        val bits = StringBuilder("1010")
        for (ch in clean.take(18)) {
            val code = ch.code
            for (bit in 6 downTo 0) {
                bits.append(if (((code shr bit) and 1) == 1) "11" else "0")
                bits.append("0")
            }
        }
        bits.append("101")
        val unit = max(1.0f, maxBarsWidth.toFloat() / bits.length.toFloat())
        var x = startX
        for (c in bits) {
            if (c == '1') {
                canvas.drawRect(x, topY.toFloat(), x + unit, (topY + 34).toFloat(), barPaint)
            }
            x += unit
        }
        canvas.drawText(clean, canvasWidth / 2f, (topY + 52).toFloat(), textPaint)
    }

    private fun buildPrintableReceiptHtml(text: String, widthMm: Int): String {
        val safe = TextUtils.htmlEncode(text.replace("\r\n", "\n")).replace("\n", "<br/>")
        val cssWidth = if (widthMm >= 72) 72 else 52
        return "<!DOCTYPE html><html lang=\"ar\" dir=\"rtl\"><head><meta charset=\"UTF-8\"/>" +
            "<style>" +
            "@page { margin: 2mm; }" +
            "body { margin: 0; padding: 6px 8px; background: #fff; color: #000; font-family: sans-serif; direction: rtl; }" +
            ".receipt { width: ${cssWidth}mm; margin: 0 auto; font-size: 12px; line-height: 1.55; font-weight: 600; word-wrap: break-word; }" +
            "</style></head><body><div class=\"receipt\">$safe</div></body></html>"
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private fun ensureBluetoothEnabled(
        call: PluginCall,
        activityCallbackName: String,
        onReady: () -> Unit,
    ) {
        val adapter = resolveBluetoothAdapter()
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device")
            return
        }
        val enabled = try {
            adapter.isEnabled
        } catch (_: SecurityException) {
            false
        }
        if (enabled) {
            onReady()
            return
        }
        val act = activity
        if (act == null) {
            call.reject("Bluetooth is disabled")
            return
        }
        act.runOnUiThread {
            try {
                val enableIntent = Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)
                startActivityForResult(call, enableIntent, activityCallbackName)
            } catch (_: Exception) {
                call.reject("Bluetooth is disabled")
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun buildDeviceJson(device: BluetoothDevice, paired: Boolean): JSObject {
        val addr = device.address.orEmpty()
        val name = safeName(device)
        val connected = isDeviceCurrentlyConnected(addr)
        return JSObject().apply {
            put("name", name.ifEmpty { "طابعة Bluetooth ($addr)" })
            put("address", addr)
            put("transport", if (device.type == BluetoothDevice.DEVICE_TYPE_LE) "ble" else "classic")
            put("paired", paired || device.bondState == BluetoothDevice.BOND_BONDED)
            put("bondState", bondStateLabel(device.bondState))
            put("connected", connected)
        }
    }

    private fun bondStateLabel(state: Int): String = when (state) {
        BluetoothDevice.BOND_BONDED -> "paired"
        BluetoothDevice.BOND_BONDING -> "pairing"
        else -> "unpaired"
    }

    @SuppressLint("MissingPermission")
    private fun currentConnectedBondState(): String {
        val dev = connectedDevice ?: return "unpaired"
        return try {
            bondStateLabel(dev.bondState)
        } catch (_: SecurityException) {
            "unknown"
        }
    }

    private fun isDeviceCurrentlyConnected(address: String): Boolean {
        val last = lastConnectedAddress ?: return false
        if (!last.equals(address, ignoreCase = true)) return false
        return isRfcommAlive() || (activeGatt != null && gattReady && activeGattWriteChar != null)
    }

    private fun isRfcommAlive(): Boolean {
        val s = socket ?: return false
        return try {
            s.isConnected
        } catch (_: Exception) {
            false
        }
    }

    private fun rejectConnectPermissionDenied(call: PluginCall) {
        val permanentlyDenied = isPermissionPermanentlyDenied(Manifest.permission.BLUETOOTH_CONNECT)
        val extra = if (permanentlyDenied) " (permanently_denied)" else ""
        call.reject("Bluetooth connect permission was denied$extra")
    }

    private fun isPermissionPermanentlyDenied(permission: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S && permission == Manifest.permission.BLUETOOTH_CONNECT) {
            return false
        }
        val act = activity ?: return false
        val denied = context.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED
        return denied && !ActivityCompat.shouldShowRequestPermissionRationale(act, permission)
    }

    private fun resolveBluetoothAdapter(): BluetoothAdapter? {
        val ctx = context ?: return null
        val manager = ctx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        @Suppress("DEPRECATION")
        return manager?.adapter ?: BluetoothAdapter.getDefaultAdapter()
    }

    private fun closeConnections() {
        closeSocketQuietly()
        closeGatt()
    }

    private fun closeSocketQuietly() {
        val old = socket
        socket = null
        connectedDevice = null
        if (old != null) {
            try {
                old.outputStream.close()
            } catch (_: Exception) {}
            try {
                old.close()
            } catch (_: Exception) {}
        }
    }

    @SuppressLint("MissingPermission")
    private fun closeGatt() {
        val gatt = activeGatt
        activeGatt = null
        activeGattWriteChar = null
        gattReady = false
        if (gatt != null) {
            try {
                gatt.disconnect()
            } catch (_: Exception) {}
            try {
                gatt.close()
            } catch (_: Exception) {}
        }
    }

    private fun needsConnectPermission(): Boolean {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
    }

    private fun hasRequiredConnectPermission(): Boolean = !needsConnectPermission()

    private fun hasRequiredScanPermission(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            context.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
    }

    private fun hasLegacyLocationPermission(): Boolean {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ||
            Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
            context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }

    private fun hasScanPermissionForCurrentSdk(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            hasRequiredScanPermission()
        } else {
            hasLegacyLocationPermission()
        }
    }

    @SuppressLint("MissingPermission")
    private fun safeName(device: BluetoothDevice): String {
        return try {
            device.name?.trim().orEmpty()
        } catch (_: SecurityException) {
            ""
        }
    }

    private fun isValidMac(address: String): Boolean {
        return address.isNotBlank() && BluetoothAdapter.checkBluetoothAddress(address)
    }

    private fun containsNonAscii(text: String): Boolean {
        for (ch in text) {
            if (ch.code > 127) return true
        }
        return false
    }

    private fun parseWidthMm(raw: Int?): Int = if (raw != null && raw >= 72) 80 else 58

    private fun messageOf(e: Exception): String = e.localizedMessage ?: e.javaClass.simpleName

    override fun handleOnDestroy() {
        stopDiscoveryInternal()
        clearPairReceiver()
        activePrintWebView = null
        executor.execute { closeConnections() }
        executor.shutdown()
        super.handleOnDestroy()
    }
}
