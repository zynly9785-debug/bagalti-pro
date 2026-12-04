package com.grocery.pos

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import com.google.android.material.switchmaterial.SwitchMaterial
import com.grocery.pos.data.GroceryDomainRules
import com.grocery.pos.data.SupabaseSyncRepository
import kotlinx.coroutines.launch
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class SettingsActivity : AppCompatActivity() {

    private lateinit var session: GrocerySessionManager
    private lateinit var syncRepo: SupabaseSyncRepository
    private lateinit var backupManager: DailyLocalBackupManager
    private lateinit var prefs: SharedPreferences

    private lateinit var etStoreNameSetting: EditText
    private lateinit var switchBiometric: SwitchMaterial
    private lateinit var tvConnectedPrinter: TextView
    private lateinit var tvCloudBackupScheduleStatus: TextView
    private lateinit var tvSubscriptionExpiry: TextView
    private lateinit var btnCloudAuto3xDaily: Button

    private val bluetoothEnableLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) {
        val adapter = BarcodeAndPrinterHelper.resolveBluetoothAdapter(this)
        if (adapter?.isEnabled == true) {
            Toast.makeText(this, "تم تشغيل البلوتوث بنجاح", Toast.LENGTH_SHORT).show()
        }
    }

    private val bluetoothPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        val granted = grants[Manifest.permission.BLUETOOTH_CONNECT] == true ||
            Build.VERSION.SDK_INT < Build.VERSION_CODES.S
        if (granted) {
            findPairedPrinters()
        } else {
            Toast.makeText(this, "يرجى منح صلاحية البلوتوث لإظهار الأجهزة المقترنة", Toast.LENGTH_LONG).show()
        }
    }

    private val restoreZipLauncher = registerForActivityResult(
        ActivityResultContracts.GetContent(),
    ) { uri ->
        if (uri != null) {
            Toast.makeText(this, "تم اختيار ملف النسخة الاحتياطية بنجاح", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)

        session = GrocerySessionManager(this)
        syncRepo = SupabaseSyncRepository(this)
        backupManager = DailyLocalBackupManager(this)
        prefs = getSharedPreferences(GrocerySessionManager.PREFS_NAME, MODE_PRIVATE)

        etStoreNameSetting = findViewById(R.id.etStoreNameSetting)
        switchBiometric = findViewById(R.id.switchBiometric)
        tvConnectedPrinter = findViewById(R.id.tvConnectedPrinter)
        tvCloudBackupScheduleStatus = findViewById(R.id.tvCloudBackupScheduleStatus)
        tvSubscriptionExpiry = findViewById(R.id.tvSubscriptionExpiry)
        btnCloudAuto3xDaily = findViewById(R.id.btnCloudAuto3xDaily)

        val btnStoreNotifications = findViewById<Button>(R.id.btnStoreNotifications)
        val btnSyncCloudNow = findViewById<Button>(R.id.btnSyncCloudNow)
        val btnOpenBluetoothSettings = findViewById<Button>(R.id.btnOpenBluetoothSettings)
        val btnFindPairedPrinters = findViewById<Button>(R.id.btnFindPairedPrinters)
        val btnBackupEmail = findViewById<Button>(R.id.btnBackupEmail)
        val btnRestoreAllLocalBackups = findViewById<Button>(R.id.btnRestoreAllLocalBackups)
        val btnRestoreBackup = findViewById<Button>(R.id.btnRestoreBackup)
        val btnCallSupport = findViewById<Button>(R.id.btnCallSupport)
        val btnWhatsappSupport = findViewById<Button>(R.id.btnWhatsappSupport)
        val btnSmsSupport = findViewById<Button>(R.id.btnSmsSupport)

        etStoreNameSetting.setText(session.getStoreName())
        switchBiometric.isChecked = session.isBiometricEnabled()
        refreshPrinterLabel()
        refreshCloudScheduleUi()
        refreshSubscriptionSummary()

        switchBiometric.setOnCheckedChangeListener { _, isChecked ->
            if (isChecked) authenticateBiometric() else session.setBiometricEnabled(false)
        }

        btnStoreNotifications.setOnClickListener { openNotificationsInbox() }
        btnSyncCloudNow.setOnClickListener { runManualSync() }
        btnOpenBluetoothSettings.setOnClickListener { enableBluetoothOrOpenSettings() }
        btnFindPairedPrinters.setOnClickListener { findPairedPrinters() }

        btnCloudAuto3xDaily.setOnClickListener {
            val currently3x = prefs.getString("cloud_backup_frequency", "daily") == "three_times_daily"
            val nextFreq = if (currently3x) "daily" else "three_times_daily"
            prefs.edit()
                .putString("cloud_backup_frequency", nextFreq)
                .putBoolean("cloud_auto_3x_daily", !currently3x)
                .putLong("cloud_backup_interval_ms", if (currently3x) 86_400_000L else 28_800_000L)
                .apply()
            refreshCloudScheduleUi()
            Toast.makeText(
                this,
                if (!currently3x) "تم تفعيل النسخ السحابي التلقائي 3 مرات/يوم" else "تم التحويل إلى النسخ اليومي",
                Toast.LENGTH_LONG,
            ).show()
        }

        btnBackupEmail.setOnClickListener {
            val storeId = session.getActiveStoreId()
            lifecycleScope.launch {
                backupManager.ensureTodayBackup(storeId, "manual")
                Toast.makeText(this@SettingsActivity, "تم تحديث نسخة اليوم بدون تكرار", Toast.LENGTH_SHORT).show()
                backupRoomDbToEmail()
            }
        }

        btnRestoreAllLocalBackups.setOnClickListener {
            val storeId = session.getActiveStoreId()
            lifecycleScope.launch {
                try {
                    val res = backupManager.restoreAllLocalBackups(storeId)
                    Toast.makeText(
                        this@SettingsActivity,
                        "تم استرجاع ${res.filesCount} ملف محلي بنجاح (${res.totalRowsRestored} سجل)",
                        Toast.LENGTH_LONG,
                    ).show()
                } catch (ex: Exception) {
                    Toast.makeText(this@SettingsActivity, ex.message ?: "تعذر الاسترجاع", Toast.LENGTH_LONG).show()
                }
            }
        }

        btnRestoreBackup.setOnClickListener { restoreZipLauncher.launch("application/zip") }

        btnCallSupport.setOnClickListener {
            startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:${GroceryDomainRules.SUPPORT_PHONE}")))
        }
        btnWhatsappSupport.setOnClickListener {
            val url = "https://api.whatsapp.com/send?phone=${GroceryDomainRules.SUPPORT_PHONE}&text=${Uri.encode("أهلاً أريد تجديد اشتراك تطبيق بقالتي برو")}"
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        }
        btnSmsSupport.setOnClickListener {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("sms:${GroceryDomainRules.SUPPORT_PHONE}")).apply {
                putExtra("sms_body", "طلب تجديد اشتراك تطبيق بقالتي برو")
            }
            startActivity(intent)
        }
    }

    private fun refreshSubscriptionSummary() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@SettingsActivity)
            val dao = db.groceryDao()
            val store = dao.getStoreById(session.getActiveStoreId())
            val sub = session.evaluateCurrentStoreSubscription(dao)
            val startStr = store?.let { GroceryDomainRules.formatDateOnly(it.subscriptionStart.takeIf { s -> s > 0 } ?: it.createdAt) } ?: "-"
            val endStr = store?.let { GroceryDomainRules.formatDateOnly(it.subscriptionEnd) } ?: "-"
            tvSubscriptionExpiry.text =
                "بداية الاشتراك: $startStr | الانتهاء: $endStr | المتبقي: ${sub.daysRemaining} يوم"
        }
    }

    private fun openNotificationsInbox() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@SettingsActivity)
            val dao = db.groceryDao()
            val storeId = session.getActiveStoreId()
            val store = dao.getStoreById(storeId)
            syncRepo.syncStoreNotifications(storeId, store?.cloudStoreId, dao)
            val list = dao.getStoreNotifications(storeId)

            val content = if (list.isEmpty()) {
                "لا توجد رسائل من إدارة التطبيق حالياً."
            } else {
                list.joinToString("\n────────────────────\n") { n ->
                    "${if (n.isRead == 0) "● جديد: " else ""}${n.title}\n${n.message}\n${n.createdAt}"
                }
            }
            AlertDialog.Builder(this@SettingsActivity)
                .setTitle("رسائل إدارة التطبيق والإشعارات")
                .setMessage(content)
                .setPositiveButton("تحديد الكل كمقروء") { _, _ ->
                    lifecycleScope.launch {
                        dao.markAllNotificationsRead(storeId, GroceryDomainRules.formatDateTime(session.updateAndGetHighWatermarkMillis()))
                    }
                }
                .setNegativeButton("إغلاق", null)
                .show()
        }
    }

    private fun runManualSync() {
        lifecycleScope.launch {
            val db = GrocerySessionManager.ensureDatabaseReady(this@SettingsActivity)
            val res = syncRepo.synchronizeStoreData(session.getActiveStoreId(), db.groceryDao())
            Toast.makeText(
                this@SettingsActivity,
                "${res.message} (طابور: ${res.syncedQueueCount}، إشعارات: ${res.pulledNotificationsCount})",
                Toast.LENGTH_LONG,
            ).show()
            refreshSubscriptionSummary()
        }
    }

    @SuppressLint("MissingPermission")
    private fun enableBluetoothOrOpenSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
        ) {
            bluetoothPermissionLauncher.launch(
                arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN),
            )
            return
        }
        val adapter = BarcodeAndPrinterHelper.resolveBluetoothAdapter(this)
        if (adapter == null) {
            Toast.makeText(this, "هذا الجهاز لا يدعم البلوتوث", Toast.LENGTH_SHORT).show()
            return
        }
        if (!adapter.isEnabled) {
            try {
                bluetoothEnableLauncher.launch(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))
                return
            } catch (_: Exception) {
            }
        }
        try {
            startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
        } catch (_: Exception) {
            Toast.makeText(this, "تعذر فتح إعدادات البلوتوث", Toast.LENGTH_SHORT).show()
        }
    }

    @SuppressLint("MissingPermission")
    private fun findPairedPrinters() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
        ) {
            bluetoothPermissionLauncher.launch(
                arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN),
            )
            return
        }

        val adapter = BarcodeAndPrinterHelper.resolveBluetoothAdapter(this)
        if (adapter == null) {
            Toast.makeText(this, "هذا الجهاز لا يدعم البلوتوث", Toast.LENGTH_SHORT).show()
            return
        }
        if (!adapter.isEnabled) {
            Toast.makeText(this, "يرجى تشغيل البلوتوث أولاً", Toast.LENGTH_SHORT).show()
            enableBluetoothOrOpenSettings()
            return
        }

        val bonded = adapter.bondedDevices
        if (bonded.isNullOrEmpty()) {
            Toast.makeText(this, "لا توجد أجهزة مقترنة. اقترن بالطابعة أولاً.", Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
            return
        }

        val deviceList = ArrayList<BluetoothDevice>(bonded)
        val labels = deviceList.map { "${it.name ?: "جهاز بلوتوث"}\n${it.address}" }.toTypedArray()

        AlertDialog.Builder(this)
            .setTitle("الأجهزة والطابعات المقترنة (${deviceList.size})")
            .setItems(labels) { _, which ->
                val chosen = deviceList[which]
                val chosenName = chosen.name ?: chosen.address
                prefs.edit()
                    .putString("thermal_printer", chosenName)
                    .putString("thermal_printer_address", chosen.address)
                    .apply()
                refreshPrinterLabel()
                Toast.makeText(this, "تم ربط الطابعة: $chosenName", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun refreshPrinterLabel() {
        val printerName = prefs.getString("thermal_printer", "").orEmpty()
        val printerAddr = prefs.getString("thermal_printer_address", "").orEmpty()
        tvConnectedPrinter.text = if (printerName.isNotEmpty()) {
            "الطابعة الحالية: $printerName${if (printerAddr.isEmpty()) "" else " ($printerAddr)"}"
        } else {
            "الطابعة الحالية: غير مربوط"
        }
    }

    private fun refreshCloudScheduleUi() {
        val is3x = prefs.getString("cloud_backup_frequency", "daily") == "three_times_daily"
        tvCloudBackupScheduleStatus.text = if (is3x) {
            "النسخ السحابي التلقائي: مفعل 3 مرات في اليوم (كل 8 ساعات)"
        } else {
            "النسخ السحابي التلقائي: يومي (كل 24 ساعة)"
        }
        btnCloudAuto3xDaily.text = if (is3x) {
            "النسخ السحابي 3 مرات/يوم مفعل ✓ (إلغاء)"
        } else {
            "تفعيل النسخ السحابي التلقائي (3 مرات/يوم - كل 8 ساعات)"
        }
    }

    private fun authenticateBiometric() {
        val executor = ContextCompat.getMainExecutor(this)
        val prompt = BiometricPrompt(
            this,
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    super.onAuthenticationSucceeded(result)
                    session.setBiometricEnabled(true)
                    Toast.makeText(this@SettingsActivity, "تم تفعيل المصادقة بالبصمة بنجاح!", Toast.LENGTH_SHORT).show()
                }

                override fun onAuthenticationFailed() {
                    super.onAuthenticationFailed()
                    switchBiometric.isChecked = false
                    Toast.makeText(this@SettingsActivity, "فشل التعرف على البصمة", Toast.LENGTH_SHORT).show()
                }
            },
        )
        val promptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle("تأكيد البصمة")
            .setSubtitle("ضع إصبعك على الماسح لتفعيل الدخول بالبصمة")
            .setNegativeButtonText("إلغاء")
            .build()
        prompt.authenticate(promptInfo)
    }

    private fun backupRoomDbToEmail() {
        try {
            val dbFile = getDatabasePath("grocery_pos_room.db")
            if (!dbFile.exists()) return
            val zipFile = File(getExternalFilesDir(null), "grocery_backup.zip")
            ZipOutputStream(FileOutputStream(zipFile)).use { zos ->
                FileInputStream(dbFile).use { fis ->
                    zos.putNextEntry(ZipEntry(dbFile.name))
                    fis.copyTo(zos)
                    zos.closeEntry()
                }
            }
            val fileUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", zipFile)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "application/zip"
                putExtra(Intent.EXTRA_SUBJECT, "نسخة احتياطية لقاعدة بيانات بقالتي برو")
                putExtra(Intent.EXTRA_TEXT, "مرفق ملف النسخة الاحتياطية المضغوطة لقاعدة Room.")
                putExtra(Intent.EXTRA_STREAM, fileUri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(intent, "إرسال النسخة الاحتياطية"))
        } catch (ex: Exception) {
            Toast.makeText(this, "حدث خطأ أثناء ضغط قاعدة البيانات: ${ex.message}", Toast.LENGTH_LONG).show()
        }
    }
}
